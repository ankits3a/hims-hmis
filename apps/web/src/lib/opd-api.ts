import { api, ApiError } from "./api";
import type { WireMatchLane } from "./patients-api";
import type { WireContinuityAnchor } from "./walk-in-routing";
import type { Eye, TaperStep } from "./eye-line";
import type { RxLineSource } from "../../../../packages/contracts/src/rx-line";
import type { GuardianRelation, WirePatientAbsent } from "../../../../packages/contracts/src/patient-absent";
export { GUARDIAN_NAME_MAX, GUARDIAN_RELATIONS, SELF_RELATION, guardianMayStandIn } from "../../../../packages/contracts/src/patient-absent";
export type { GuardianRelation, WirePatientAbsent } from "../../../../packages/contracts/src/patient-absent";

/**
 * The OPD wire contract, shared by all six Plan 07 screens (the plan's File Structure names this file
 * as the one place the shapes live). Every `Date` column of the three OPD controllers arrives
 * JSON-serialized as an ISO string, and every IST calendar date as 'YYYY-MM-DD' — the Plan 05 wire-type
 * convention. The server stays authoritative: nothing here validates, it only describes what arrives.
 */

// ——— small closed vocabularies the screens branch and label on (D1 / D2 / D7) ———

/*
  The vitals desk's wire shapes live in packages/contracts/src/vitals-entry.ts, the ONE source the
  web bay and the phone app (apps/mobile) both read. They are re-exported so every import of them
  from this file keeps working.
*/
import type {
  WirePatientSummary, WireDangerFlag, WireBenchState, WireEscalationState, WireBenchRow, WireVitalKey, WirePreStage, WireVitalsPostBody, WireEscalationReading,
  WireVisitOnBench,
} from "../../../../packages/contracts/src/vitals-entry";
export type {
  WirePatientSummary, WireDangerFlag, WireBenchState, WireEscalationState, WireBenchRow, WireRange, WireVitalKey, WireBandKey, WirePreStage,
  WireBandConfig, WireDangerRanges, WireReadingSource, WireReading, WireBpReading, WireReadings, WireUnlockReason, WireVitalsPostBody, WireEscalationReading,
  WireVisitOnBench,
} from "../../../../packages/contracts/src/vitals-entry";
export { UNLOCK_REASONS } from "../../../../packages/contracts/src/vitals-entry";

export type OpdVisitStatus = "registered" | "waiting" | "in_consultation" | "awaiting_results" | "completed" | "abandoned";
export type OpdQueueStatus = "waiting_vitals" | "waiting" | "called" | "in_consult" | "done" | "left" | "transferred" | "cancelled";
export type OpdSessionStatus = "not_started" | "in" | "out" | "closed";
export type OpdVisitType = "new" | "revisit" | "renewal";
/** 0 danger · 1 same-day re-entry · 2 due appointment · 3 walk-in · 4 future appointment (D2). */
export type OpdQueueClass = 0 | 1 | 2 | 3 | 4;

// ——— masters ———

export type WireDepartment = {
  id: string; code: string; name: string; active: boolean;
  createdBy: string; createdAt: string; updatedBy: string; updatedAt: string;
};

export type WireRoom = {
  id: string; code: string; name: string; floor: string | null; active: boolean;
  createdBy: string; createdAt: string; updatedBy: string; updatedAt: string;
};

export type WireDoctor = {
  /* FD-29 — `code` is the DOCTOR ID the prescription letterhead prints. NOT NULL server-side: it is
     minted at creation, so the screen never has to handle a doctor without one. */
  id: string; userId: string; displayName: string; code: string; registrationNo: string | null; departmentId: string;
  specialty: string | null; active: boolean;
  /** 2026-10-04 — "Guest Faculty", "Senior Resident" (migration 0177). Optional: older servers send none. */
  designation?: string | null;
  /** #914 — the running or coming secondary department (GET /opd/doctors only). Optional: older servers send none. */
  secondary?: { departmentId: string; fromDate: string; toDate: string | null } | null;
  createdBy: string; createdAt: string; updatedBy: string; updatedAt: string;
};

export type WireSchedule = {
  id: string; doctorId: string; weekday: number; startTime: string; endTime: string; roomId: string;
  slotMinutes: number | null; validFrom: string; validTo: string | null; active: boolean;
  /** #914 — the department the session serves; null ⇒ any of the doctor's departments. */
  departmentId?: string | null;
  createdBy: string; createdAt: string;
};

export type WireLeave = {
  id: string; doctorId: string; fromDate: string; toDate: string; reason: string;
  status: "scheduled" | "cancelled"; createdBy: string; createdAt: string;
  cancelledBy: string | null; cancelledAt: string | null;
};

/**
 * RC-4 T2/T4 — THE COUNTER FLOW, TWO AXES, MIRRORED FROM `modules/opd/config.ts:98-101`.
 *
 * The web cannot import core, so the enums are restated here and PINNED against the core file read
 * as text by `registration-counter.test.tsx` — the same discipline `SEAT_TENDER_ORDER` uses on
 * `tender-editor.tsx`. The SEQUENCE decides whether a walk-in joins the queue at open (`queue_first`,
 * the shipped behaviour) or after billing (`bill_first`, the deferred join). The TOKEN LANE decides
 * only when the slip leaves the printer and which stamp it wears — allocation never moves with it,
 * and it is meaningful only under `queue_first`. Both are HOSPITAL-WIDE on `opd_config`: one setting
 * for every counter, not one per department.
 */
export const COUNTER_SEQUENCES = ["queue_first", "bill_first"] as const;
export type CounterSequence = (typeof COUNTER_SEQUENCES)[number];
export const TOKEN_LANES = ["token_first", "token_on_payment"] as const;
export type TokenLane = (typeof TOKEN_LANES)[number];
export type WireCounterFlow = { counterSequence: CounterSequence; tokenLane: TokenLane };

export type WireOpdConfig = WireCounterFlow & {
  slotMinutes: number; followUpDefaultDays: number; followUpExtensionDays: number[];
  extensionCapPerDoctorPerMonth: number; maxSkipsBeforeLeft: number; perkEveryNth: number | null;
  dangerRanges: unknown; letterhead: { name: string; addressLines: string[] };
};

export function getOpdConfig(): Promise<WireOpdConfig> {
  return api("GET", "/opd/config");
}

/**
 * RC-4 T4 — the flow pill's own write. `PUT /opd/config/counter-flow` takes EXACTLY these two keys
 * (`counterFlowBody` strips everything else), under `opd.counter.flow.manage` — narrower than the
 * config editor's permission on purpose, so the body here must never be widened toward
 * `WireOpdConfig`: a supervisor holding only the pill must not reach danger ranges through it.
 */
export function putCounterFlow(body: Partial<WireCounterFlow>): Promise<WireOpdConfig> {
  return api("PUT", "/opd/config/counter-flow", body);
}

// ——— patients, as the OPD module is allowed to see them (§14 / D-37) ———


// ——— appointments and slots ———

export type WireSlot = {
  start: string; end: string; roomId: string; scheduleId: string; booked: boolean; past: boolean;
  /** #914 — the session's department; null when it names none. Optional: older servers. */
  departmentId?: string | null;
};

export type WireAppointment = {
  id: string; patientId: string; doctorId: string; departmentId: string; serviceDate: string;
  slotStart: string; slotEnd: string;
  status: "booked" | "checked_in" | "cancelled" | "no_show" | "needs_rebooking" | "rescheduled";
  source: "desk" | "phone"; note: string | null; encounterId: string | null;
  rescheduledToId: string | null; rescheduledFromId: string | null; cancelReason: string | null; leaveId: string | null;
  bookedBy: string; bookedAt: string; updatedBy: string; updatedAt: string;
  /** Owner 2026-10-09 — how the patient is seen. The number travels only on the contact read. */
  mode?: "in_person" | "tele"; telePhone?: string | null;
  /** The desk's money mark on a tele-call (list route only): what it costs, and whether that is met. */
  teleDesk?: { amountPaise: number | null; covered: boolean };
  /** E2.1 — booked or moved from the copilot chat (the server reads it from the copilot's act record). */
  viaCopilot?: true;
  advanceReceiptId?: string | null; advanceQuotePaise?: number | null; advanceQuotedAt?: string | null;
  /** present on the list route, absent on the write routes' bare row */
  patient?: WirePatientSummary | null;
};

// ——— the encounter spine, the queue, vitals and the e-Rx ———

export type WireEncounter = {
  /** Owner 2026-10-09 — a tele-call, and the doctor's two answers. Optional: an older server sends none. */
  consultMode?: string | null; teleOutcome?: string | null; teleOutcomeAt?: string | null; teleNoAnswerCount?: number | null;
  id: string; visitNo: string; patientId: string; type: string; status: OpdVisitStatus; workflowInstanceId: string;
  departmentId: string | null; doctorId: string | null; appointmentId: string | null; serviceDate: string;
  visitType: OpdVisitType; intendedPayer: string; referralSource: string | null; referrerName: string | null;
  chiefComplaint: string | null; diagnosis: string | null; icd10Code: string | null; advice: string | null;
  /** The front desk's record of the patient's words (D15) — kept apart from the doctor's `chiefComplaint`. Optional: an older server sends none. */
  deskComplaint?: string | null; deskComplaintBy?: string | null; deskComplaintAt?: string | null;
  admissionAdvised: boolean; referralTo: string | null; referralNote: string | null;
  /** Owner ruling 2026-09-24 — the visit whose doctor referred the patient here. Optional: an older server sends none. */
  referredFromEncounterId?: string | null;
  /** Consult v2 (migration 0120). Optional: an older server sends none of them. */
  examination?: WireExamFinding[] | null; treatment?: string[] | null;
  doctorNote?: string | null; internalComment?: string | null;
  diagnosisKind?: "provisional" | "final" | null; rxStockChoices?: unknown;
  /** The prescription rows written and not yet issued (consult walk 2026-09-28). Optional: an older server sends none. */
  rxDraft?: WireRxDraftLine[] | null;
  followUpDays: number | null; followUpExtended: boolean; dangerFlagged: boolean;
  consultStartedAt: string | null; consultCompletedAt: string | null;
  abandonedAt: string | null; abandonReason: string | null;
  openedBy: string; openedAt: string; updatedBy: string; updatedAt: string;
  /** present on the list/detail routes, absent on the write routes' bare row */
  patient?: WirePatientSummary | null;
};

export type WireQueueSession = {
  id: string; doctorId: string; serviceDate: string; roomId: string | null; status: OpdSessionStatus;
  nextToken: number; callsMade: number; openedAt: string | null; closedAt: string | null; createdAt: string;
};

export type WireQueueEntry = {
  id: string; seq: number; sessionId: string; encounterId: string; tokenNo: number;
  kind: "appointment" | "walk_in"; appointmentAt: string | null; status: OpdQueueStatus;
  danger: boolean; reEntry: boolean; perk: boolean;
  eligibleAt: string | null; calledAt: string | null; callCount: number; skips: number;
  doneAt: string | null; createdAt: string;
  /**
   * THE PARKED CONSULTATION (2026-09-13) — set while the patient has stepped out mid-consultation,
   * null the rest of the time. It is a mark on an `in_consult` row and NOT a status of its own, so
   * a reader asks both questions: a held patient is `status === "in_consult" && parkedAt !== null`.
   */
  parkedAt: string | null; parkedBy: string | null;
  /**
   * WHY THIS TOKEN WAS PASSED OVER, and when (2026-09-13). Null on a row that has never been
   * skipped, and null again the moment a skip is undone — "was skipped once and got it back" is a
   * fact about the DAY, which lives in the event log; this pair says only whether a skip is
   * STANDING, which is the question the rail asks to decide whether to offer the way back.
   */
  skipReason: WireSkipReason | null; skipNote: string | null; skippedAt: string | null;
};

/**
 * The five reasons an OPD token is passed over, plus `other` — mirrored from
 * `apps/core/src/modules/opd/skip-reasons.ts`, which the route's zod enum reads. Coded and never
 * free text, because a coded reason can be counted: "how many turns were lost to the billing queue
 * this month" is a question the hospital gets to ask of its own day.
 */
export const SKIP_REASONS = ["absent", "stepped_out", "at_billing", "at_investigation", "not_ready", "other"] as const;
export type WireSkipReason = (typeof SKIP_REASONS)[number];

/** A queue row as the desk and the consultation screen read it: the row plus the engine's verdict. */
export type WireQueueEntryView = WireQueueEntry & {
  position: number | null;
  queueClass: OpdQueueClass | null;
  /** Owner 2026-10-09 — a tele-call: its slot time sits where a token does, with a phone icon. No money mark ever. */
  tele?: boolean;
  encounter: {
    id: string; patientId: string; visitType: string; dangerFlagged: boolean; status: string;
    /** Owner ruling 2026-09-24 — an internal referral opened this visit. Optional: an older server sends none. */
    referredFromEncounterId?: string | null;
    /** #914 — the visit's department; another one than the board's on a covering doctor's line. Optional: older servers. */
    departmentId?: string | null;
    departmentName?: string | null;
    /**
     * OWNER RULING 2026-09-20 — the two sentences that explain an unpaid token. `feeBypassReason`
     * is the front desk's or the bay's (FD-32: why this patient reached the nurse unbilled);
     * `consultFeeOverrideReason` is the doctor's own, and its presence is what put an unsettled
     * token back in the callable order. Optional on the wire: an older server sends neither.
     */
    feeBypassReason?: string | null; consultFeeOverrideReason?: string | null;
    /** Owner 2026-10-07 — the guardian came with the reports; no vitals. Optional: an older server sends none. */
    patientAbsent?: WirePatientAbsent | null;
  };
  patient: WirePatientSummary | null;
  /**
   * RC-4 T3 — THE PAID STAMP, AND IT WAS ALREADY ON THE WIRE. **Third time this series.**
   *
   * MEASURED before writing anything, because the phase doc told this task to: core's
   * `QueueEntryView` has carried `feeStatus` since RC-1 T3 (`opd/queue.ts:56`), `listQueue` fills it
   * from `encounterFeeStatuses` (`:92`), and `opd-queue.controller.ts:148` returns the result with
   * **no serializer between**. Two web screens have read that route the whole time and neither type
   * declared the field — so **no core change was needed here either**, exactly as with RC-3 T4's
   * `avgConsultMinutes` and `matchedOn` before it.
   *
   * `null` is a real value and not an absence: it means the encounter has no fee status to report,
   * which is different from `"unsettled"`. A consumer that treats `null` as unpaid would stamp
   * UNPAID on a row the server declined to characterise.
   *
   * DERIVED, NEVER STORED — which is why RC-3 T3 could make the event flip BOTH ways and why a
   * client must never recompute paid-ness from an invoice. `encounterFeeStatuses` is the one
   * projection; a second truth function is a board that can disagree with the gate.
   */
  /** ABSENT on a tele-call's row (fix round 2026-10-09): such a row carries no money key at all. */
  feeStatus?: "free" | "settled" | "credit" | "unsettled" | null;
};

/**
 * PLAN 07d T5 / DD4 — one advised test. The price is a SNAPSHOT taken when the doctor advised it,
 * never a live lookup: the slip is a quotation from a particular afternoon and the counter reprices.
 */
/** `pricePaise` null: the tariff had no price when it was advised (#609) — printed as "Rate at counter". */
export type WireAdvisedTest = { serviceId: string; code: string; name: string; pricePaise: number | null };

/** PLAN 07d T5 — `GET /tariff/price-list`: the active version's list price per active service. */
export type WirePriceListRow = {
  serviceId: string; code: string; name: string; category: string; pricePaise: number;
};

export type WireQueueView = {
  session: WireQueueSession; doctor: WireDoctor; ordered: WireQueueEntryView[];
  current: WireQueueEntryView | null; inConsult: WireQueueEntryView[];
  /** The tokens that fell out after the skip cap — newest first. `counts.left` counts them; this names them. */
  left: WireQueueEntryView[];
  /**
   * OWNER RULING 2026-09-20 — waiting, vitals done, fee unsettled, nobody has opened them: held out
   * of `ordered` (so `callNext` cannot reach them and the hall's board never announces them) and
   * listed here for the one screen that may act on them, the treating doctor's. Defaulted to `[]`
   * by every reader: a tab talking to an older server must show no group rather than crash.
   */
  heldForPayment?: WireQueueEntryView[];
  waitingVitals: number;
  counts: { waiting: number; called: number; inConsult: number; done: number; left: number; heldForPayment?: number };
};

/**
 * PLAN 16a T6 — the check-suite shapes the consult screen renders.
 *
 * They live here rather than in the screen because every other `Wire*` in this app does, and a
 * type that describes a server response is the app's shared vocabulary rather than one screen's
 * private business. `WireMedicine` and the coverage shape deliberately do NOT join them: those are
 * FORMULARY responses and belong to `formulary-api.ts`, which T7 creates.
 */
export type WireHitAgainst =
  | { scope: "in_rx"; lineIndex: number }
  | { scope: "prior"; prescriptionId: string; issuedAt: string; assumedCurrent: boolean };

export type WireInteractionHit = {
  severity: "severe" | "moderate"; lineIndex: number; note: string; against: WireHitAgainst;
  /** The interacting pair. The client echoes it on an override so the server knows WHAT was cleared (C5). */
  saltPair: [string, string];
};

export type WireDuplicateHit = {
  moiety: string; lineIndex: number; hard: boolean; against: WireHitAgainst;
  /** FORMULARY P23 — a second agent of this therapeutic class, beside `with`. Absent on a same-moiety duplicate. */
  drugClass?: string; with?: string;
};

/**
 * FORMULARY P24 — what the patient's own coded DIAGNOSIS forbids.
 *
 * Deliberately NOT part of `WireRxNotice`. That union is discriminated by `"severity" in hit`, and
 * a drug-disease hit carries a severity too — folding it in would make every one of them render as
 * an interaction. It travels in its own field and the screen renders it in its own block.
 */
export type WireDrugDiseaseAlternative = { moiety: string; label: string };

/**
 * #621 — a renal dose warning: a REVIEWED monograph's band the patient's latest eGFR reaches (with its
 * age in days), or no eGFR within 90 days for a drug that has a rule. Always hard: a reason clears it.
 */
export type WireRenalHit = {
  lineIndex: number;
  genericId: string;
  genericName: string;
  kind: "band" | "no_recent_kidney_function";
  severity: "reduce" | "avoid" | null;
  dose: string | null;
  egfr: number | null;
  sampledAt: string | null;
  ageDays: number | null;
  reason: "no_result" | "stale" | "no_dob" | "sex_not_binary" | "under_18" | null;
};
export type WireDrugDiseaseHit = {
  severity: "severe" | "moderate";
  lineIndex: number;
  moiety: string;
  icd10Prefix: string;
  icd10Title: string;
  diagnosis: { code: string; text: string; codedOn: string };
  note: string;
  /** Already VETTED by the server against this patient — an offer here is safe to show (D6). */
  alternatives: WireDrugDiseaseAlternative[];
  /** The diagnosis is over a year old, which is why a severe rule arrived as a notice. */
  stale: boolean;
};

/** A soft hit is either kind: the screen renders them together and never gates on them (DD3). */
export type WireRxNotice = WireInteractionHit | WireDuplicateHit;

/** `true` for an interaction hit — the discriminant the two kinds actually differ by. */
export function isInteractionHit(hit: WireRxNotice): hit is WireInteractionHit {
  return "severity" in hit;
}

export type WireDoctorSummary = {
  doctor: WireDoctor; sessionId: string | null; status: OpdSessionStatus | "none";
  waitingCount: number; waitingVitalsCount: number; nowServing: number | null;
  scheduledToday: boolean; roomCode: string | null;
  /**
   * RC-3 T4 / D7 — the wait model's pace term, and it was ALREADY ON THE WIRE.
   *
   * MEASURED before writing anything, because the phase doc told this task to: RC-1 T5 put
   * `avgConsultMinutes` on `DoctorSummary` (`opd/queue.ts:252`), `summaryByDoctor` batches the
   * department read and fills it (`queue.ts:293-306`), and `opd-queue.controller.ts:109` returns
   * `DoctorSummary[]` with no serializer between. So `GET /opd/queues/summary` has been sending
   * this number since RC-1 and **the web type was the only thing that could not see it** — no
   * core change was needed for the wait model, only a type that stopped being narrower than its
   * producer. That is the eight-rails finding of §1 in its smallest possible form.
   *
   * REQUIRED, not optional: the column is `NOT NULL DEFAULT 6` (`0048_counter_flow.sql`) and the
   * mapper falls back to 6 for a department it could not read, so every row the server emits
   * carries a number. Declaring it optional would let a consumer write `?? 6` and quietly reinvent
   * the fallback in a second place.
   */
  avgConsultMinutes: number;
  /**
   * FD-7 T8 — WHY a doctor is not on today's board. `scheduledToday` now means "working today" and
   * is false for a doctor on approved leave; this says whether leave is the reason, because "not
   * scheduled" and "away today" are different sentences to say to a patient who asked for him by
   * name. Before T8 the server never consulted `opd_doctor_leaves` on the queue side at all.
   */
  onLeaveToday: boolean;
  /** #914 — the doctor's second department that day; they are listed there too. Optional: older servers. */
  secondaryDepartmentId?: string | null;
};

/** The public board (§11.5): token, room and doctor ONLY — no patient identity ever reaches this shape. */
export type WireBoardItem = {
  sessionId: string; roomId: string | null; roomCode: string | null; doctorId: string; doctorName: string;
  departmentName: string; status: OpdSessionStatus; nowServing: number | null; next: number[]; waitingCount: number;
};

export type WireOpenVisitResult = {
  encounter: WireEncounter; queueEntry: WireQueueEntry; tokenNo: number; sessionId: string;
  roomId: string | null; visitType: OpdVisitType; doctorScheduledToday: boolean;
};



export type WireVitals = {
  id: string; encounterId: string; patientId: string;
  heightCm: number | null; weightKg: number | null; sbp: number | null; dbp: number | null;
  pulse: number | null; rr: number | null; spo2: number | null; tempC: number | null;
  muacCm: number | null; notes: string | null;
  /** Owner 2026-10-08 — finger-prick glucose (mg/dL) and when it was taken. Optional: an older server, or an older chart's fixture, sends neither. */
  glucoseMgDl?: number | null; glucoseTiming?: "fasting" | "random" | "after_food" | null;
  ageYearsAtRecord: number | null; band: "infant" | "child_1_5" | "child_6_12" | "adult";
  dangerFlags: WireDangerFlag[]; recordedBy: string; recordedAt: string;
  /**
   * Who recorded it, as a person rather than a ULID: `users.fullName`, falling back to the
   * username and only then to the id. The kernel hands no caller a display name, so the OPD
   * module resolves it — see `opd/vitals.ts: withRecorder`.
   */
  recordedByName: string;
  /**
   * VD-1 T1 / D1 — the reading beside the scalars. The scalars above carry the OPERATIVE take and
   * every shipped consumer keeps reading them; this is where the pair, the source and the values
   * a sanity gate held out of the chart live. `unknown` until VD-2 renders it — a wire type that
   * guesses at a shape nobody reads yet is a type that will be wrong by the time somebody does.
   */
  readings: unknown; contextChips: unknown; carriedForward: string[];
  supersedesVitalsId: string | null; amendmentReason: string | null;
  status: "active" | "superseded"; emergency: boolean;
};

export type WireRxLine = {
  drug: string; dose: string; route: string; frequency: string;
  durationDays: number | null; instructions: string | null; noSubstitution: boolean;
  /** The ophthal line. Absent on every line written before it and on every non-eye line. */
  eye?: Eye | null; taper?: TaperStep[] | null;
  /** The catalogue medicine the line was picked as — what the safety checks resolve salts from. Free typing has none. */
  medicineId?: string | null;
  /** Decision 0050 P0 — typed, searched, suggested, from a set, a repeat, a voice note or the desk's paper. Audit and learning only. */
  source?: RxLineSource | null;
  /** #620 — the suggestion event a filled line was taken from. Audit and learning only. */
  suggestionEventId?: string | null;
};

/** An editor row as typed — blanks allowed; `durationDays` is the box's text. Not a prescription line. */
export type WireRxDraftLine = {
  drug: string; dose: string; route: string; frequency: string; durationDays: string | number | null;
  instructions: string; noSubstitution: boolean; medicineId?: string | null; eye?: Eye | null; taper?: TaperStep[] | null;
  /** Decision 0050 P0 — where the row came from; absent on a row typed by hand and on every older draft. */
  source?: RxLineSource;
  /** #620 — a filled row's suggestion event, and the row as it was offered (`lib/suggest-signals.ts`). */
  suggestionEventId?: string; suggestedAs?: string;
};

export type WirePrescription = {
  id: string; encounterId: string; patientId: string; doctorId: string; version: number;
  lines: WireRxLine[]; document: unknown; allergyOverrides: unknown[];
  status: "active" | "superseded"; issuedBy: string; issuedAt: string;
};

export type WireRxPrint = {
  letterhead: { name: string; addressLines: string[] };
  patient: { uhid: string; name: string | null; alias: string | null; restricted: boolean; ageYears: number | null; administrativeGender: string };
  /** The Doctor ID only — the print names no doctor and no council number (owner 2026-09-06, 2026-09-28). */
  /**
   * Owner 2026-10-04: no name. `unitNumber` is the unit ("Unit I") or, for a doctor in no unit, the Doctor
   * ID; `deptRegn` is that day's unit head's council number, null (blank) when none. `code` / `unit`
   * are the older payload's fields, read only when `unitNumber` is absent.
   */
  doctor: { unitNumber?: string; deptRegn?: string | null; code?: string | null; departmentName: string | null; unit?: string | null };
  encounter: {
    /** Owner 2026-10-09 — a tele-call's prescription prints one boxed line saying nobody examined the patient. Optional: an older server sends none. */
    tele?: boolean;
    id: string; visitNo: string; serviceDate: string; diagnosis: string | null; icd10Code: string | null;
    advice: string | null; followUpDays: number | null; chiefComplaint: string | null;
    /** PLAN 07d T5 — advised tests with the price AS OF the service date (DD4, E-9). */
    advisedTests: WireAdvisedTest[];
    /** Decision 0067 — which advised tests are done OUTSIDE the hospital. Absent on an older server. */
    outsideTestIds?: string[];
    /** The coded rows with each one's eye (board "Ophthal"). Absent on a payload from before it. */
    diagnoses?: { text: string; icd10Code: string | null; laterality: Eye | null }[];
  };
  vitals: WireVitals | null; lines: WireRxLine[]; qrPayload: string; version: number; issuedAt: string;
  /**
   * Owner ruling 2026-10-06 — who typed this prescription from the doctor's paper, or null/absent
   * when the doctor keyed it. The print says so, so a transcription never passes for a
   * doctor-signed e-prescription.
   */
  transcribedByName?: string | null;
};

export type WireTimelineItem = {
  /** Consult v2 — the visit's number, for the History browser. Optional: an older server sends none. */
  visitNo?: string;
  /** Owner 2026-10-11 — `opd`, `lab` (the lab counter's walk-in) or `pharmacy`. Optional: an older server sends none (= opd). */
  type?: string;
  encounterId: string; serviceDate: string; openedAt: string; status: string; visitType: string;
  doctorId: string | null; doctorName: string | null; departmentId: string | null; departmentName: string | null;
  diagnosis: string | null; icd10Code: string | null; prescriptionLineCount: number; dangerFlagged: boolean;
  /**
   * DESK-FIXES B — the visit an internal referral opened this one FROM (set only by the doctor's
   * `POST /refer`). Optional: an older server sends none, and absent reads as "not a referral".
   */
  referredFromEncounterId?: string | null;
};

// ——— errors ———

/**
 * The OPD error body — an OBJECT, deliberately wider than the patients/tariff modules' `code: message`
 * string prefix (opd-masters.controller.ts's toHttp). Screens branch on `code` and display `message`.
 */
export type WireOpdError = { statusCode: number; message: string; code: string; detail?: unknown };

/**
 * The displayable text of a failed OPD call. `message` is what the server wants the desk to read; a
 * zod-rejected body carries an ISSUE ARRAY there instead (Nest's BadRequestException), which
 * String(err) prints as "[object Object]"; and a body with no message at all falls back to the
 * machine `code` — never an empty banner.
 */
export function opdErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const body = e.body as { message?: unknown; code?: unknown } | null;
    if (typeof body?.message === "string" && body.message !== "") return body.message;
    if (Array.isArray(body?.message)) {
      return body.message
        .map((issue) =>
          typeof issue === "object" && issue !== null && "message" in issue
            ? String((issue as { message: unknown }).message)
            : String(issue),
        )
        .join("; ");
    }
    if (typeof body?.code === "string" && body.code !== "") return body.code;
  }
  return String(e);
}

// ——— the hospital clock ———

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;

/**
 * The IST calendar date ('YYYY-MM-DD') of an instant — the browser mirror of the server's
 * modules/opd/time.ts istDate. IST is a fixed +05:30 with no DST, so this is arithmetic: no Intl,
 * no dependency on the desk machine's timezone (which is routinely wrong on hospital hardware).
 */
export function todayIst(at: Date = new Date()): string {
  return new Date(Math.floor((at.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS).toISOString().slice(0, 10);
}

/** An IST wall time from a `datetime-local` field ('YYYY-MM-DDTHH:MM') as an ISO instant — same offset, same file. */
export function istWallToIso(wall: string): string {
  return new Date(Date.parse(`${wall}:00Z`) - IST_OFFSET_MS).toISOString();
}

// ——— tiny fetchers (the masters reads every OPD screen needs) ———

export function listDepartments(): Promise<{ items: WireDepartment[] }> {
  return api("GET", "/opd/departments");
}
export function listRooms(): Promise<{ items: WireRoom[] }> {
  return api("GET", "/opd/rooms");
}
export function listDoctors(): Promise<{ items: WireDoctor[] }> {
  return api("GET", "/opd/doctors");
}
/* ═══ #1127 (owner 2026-11-19) — OPD Admin → Doctors on the Users screen's pattern ═══ */

/** `GET /opd/doctors/admin`: the doctor row plus the login it belongs to and whether it sits this IST week. */
export type WireAdminDoctor = WireDoctor & { username: string; scheduledThisWeek: boolean; updatedByName?: string | null };
/** `GET /opd/doctors/candidates?q=`: active staff with no doctor profile; doctor-role holders first. */
export type WireDoctorCandidate = { userId: string; username: string; fullName: string; staffCode: string; isDoctorRole: boolean };
/** `GET /opd/doctors/:id/impact`: what a deactivation or a department change sends to needs_rebooking. */
export type WireDoctorImpact = { booked: number; bookedByDate: { date: string; count: number }[]; waitingToday: number };
export type WireDoctorHistoryLine = {
  at: string; actorName: string; kind: "created" | "changed" | "secondary_set" | "secondary_ended";
  changes: { field: string; from: string | null; to: string | null }[];
};
/** The panel's edit. No `code`: the Doctor ID is fixed once minted (decision 0100). */
export type DoctorPatch = {
  displayName?: string; registrationNo?: string | null; departmentId?: string;
  specialty?: string | null; designation?: string | null; active?: boolean;
};
export type DoctorPatchResult = { ok: true; needsRebooking: string[]; waitingToday: number };

export function listDoctorsForAdmin(): Promise<{ items: WireAdminDoctor[] }> {
  return api("GET", "/opd/doctors/admin");
}
export function searchDoctorCandidates(q: string): Promise<{ items: WireDoctorCandidate[] }> {
  return api("GET", `/opd/doctors/candidates?q=${encodeURIComponent(q)}`);
}
export function fetchDoctorImpact(
  doctorId: string, change: { kind: "deactivate" } | { kind: "department"; departmentId: string },
): Promise<WireDoctorImpact> {
  const qs = change.kind === "department" ? `kind=department&departmentId=${encodeURIComponent(change.departmentId)}` : "kind=deactivate";
  return api("GET", `/opd/doctors/${doctorId}/impact?${qs}`);
}
export function fetchDoctorHistory(doctorId: string): Promise<{ items: WireDoctorHistoryLine[] }> {
  return api("GET", `/opd/doctors/${doctorId}/history`);
}
export function patchDoctor(doctorId: string, patch: DoctorPatch): Promise<DoctorPatchResult> {
  return api("PATCH", `/opd/doctors/${doctorId}`, patch);
}

export function listDoctorSchedules(doctorId: string): Promise<{ items: WireSchedule[] }> {
  return api("GET", `/opd/doctors/${doctorId}/schedules`);
}
/**
 * FD-25 — `doctorId` IS NOW OPTIONAL, because the appointment seat's top bar asks a HOSPITAL-WIDE
 * question: "is any doctor on leave this week?". The route has always accepted the absent case
 * (`opd-masters.controller.ts` marks it optional); only this client hardcoded it, so the screen
 * that needed the wider read could not make it. A client change, not a server one.
 */
export function listLeaves(
  opts: { doctorId?: string; from?: string; to?: string; status?: string } = {},
): Promise<{ items: WireLeave[] }> {
  const params = new URLSearchParams();
  if (opts.doctorId !== undefined && opts.doctorId !== "") params.set("doctorId", opts.doctorId);
  if (opts.from !== undefined) params.set("from", opts.from);
  if (opts.to !== undefined) params.set("to", opts.to);
  if (opts.status !== undefined) params.set("status", opts.status);
  const qs = params.toString();
  return api("GET", `/opd/leaves${qs === "" ? "" : `?${qs}`}`);
}

/**
 * FD-25 — THE REBOOKING RAIL'S READ, with the contact opt-in the rail exists for.
 *
 * `contact=true` is accepted by the server ONLY alongside `needsRebooking=true`, and it records one
 * PHI-access row per number disclosed with the reason attached. That is deliberately narrower than
 * putting a phone on `PatientSummary`, and deliberately cheaper than N× `GET /patients/:id`, which
 * would write an audit row per row per poll and bury the real disclosures in its own noise.
 *
 * NOTE THE MISSING DATE BOUND: `listAppointments` supports only an exact `serviceDate`, so this
 * returns every `needs_rebooking` row ever created, oldest first, capped at 500. Filter it with
 * `rebookingToday` before rendering — see that function for why the raw list is the wrong list.
 */
export function listNeedsRebooking(withContact = false): Promise<{ items: WireAppointment[] }> {
  return api("GET", `/opd/appointments?needsRebooking=true${withContact ? "&contact=true" : ""}`);
}

/**
 * PLAN 07b T6/T3 — THE WALK-IN, AS ONE CALL.
 *
 * The counter used to make this journey out of several requests the browser sequenced itself, which
 * is how a patient ended up registered with no visit when one of them failed. `POST /opd/walk-in`
 * registers-or-attaches AND opens the visit in one transaction; the idempotency key is what makes a
 * retry after a timeout safe, and it is minted in ONE place so thirteen call sites cannot forget it.
 */
export type WireWalkInPatient = { existingId: string } | { register: Record<string, unknown> };

export type WireWalkInBody = {
  patient: WireWalkInPatient;
  departmentId: string;
  doctorId: string;
  /**
   * FD-7 T9 / R4 — the channel-partner slip, captured where the patient hands it over. Stored on the
   * encounter (migration 0059) so the cashier does not have to re-type it off paper that has by then
   * been put away; billing owns the check that the code binds to this patient.
   */
  attributionCode?: string;
  intendedPayer?: string;
  referralSource?: string;
  referrerName?: string;
  /**
   * The patient's own words from "what brings them in?" (owner, 2026-09-23). Only the text: the
   * server stamps who typed it and when from the session, and the consult shows it to the doctor.
   */
  deskComplaint?: string;
  acknowledgedDuplicates?: boolean;
  /** RC-1 CLOSE M2 — bill-first defers the queue join; a caller that sends "defer" reads WireWalkInDeferredResult. */
  join?: "queue" | "defer";
  /** #614 — the id `triage()` answered with; the server links its own copy of the suggestion to this visit. */
  triageId?: string;
};

export type WireWalkInResult = WireOpenVisitResult & { patientId: string; registered: boolean };
/**
 * RC-1 CLOSE M2 — what `join: "defer"` (bill-first, RC-3's flow) returns: NULL token/session/
 * entry until POST /opd/visits/:id/join-queue fills them. The shipped counter never sends `join`,
 * so WireWalkInResult stays true for it; a caller that defers MUST read this shape instead.
 */
export type WireWalkInDeferredResult = Omit<WireOpenVisitResult, "queueEntry" | "tokenNo" | "sessionId"> & {
  queueEntry: null; tokenNo: null; sessionId: null; patientId: string; registered: boolean;
};

/**
 * The near-matches a refused registration comes back with (`duplicate_suspected`).
 *
 * FD-7 T1 — this was `{id, uhid, name}`, which put five rows reading "Ramesh Kale" in front of the
 * clerk at the exact moment they decide whether to create a second medical record. Every field
 * added below was already in the server's hand (`walk-in.ts` calls `searchPatients`); `matchedOn`
 * renders through the same `matchReasonKeys` the search row uses, so a candidate says WHY it is one.
 */
export type WireDuplicateCandidate = {
  id: string;
  uhid: string;
  name: string | null;
  phone: string | null;
  administrativeGender: string;
  dob: string | null;
  isConfidential: boolean;
  matchedOn: WireMatchLane[];
};

/**
 * RC-4 T2 — the overloads say which shape comes back, so a bill-first caller cannot read `tokenNo`
 * as a number: it is `null` until `joinQueue` fills it, and the type now says so at the call site.
 */
export function walkIn(body: WireWalkInBody & { join: "defer" }, idempotencyKey: string): Promise<WireWalkInDeferredResult>;
export function walkIn(body: WireWalkInBody & { join?: "queue" }, idempotencyKey: string): Promise<WireWalkInResult>;
export function walkIn(body: WireWalkInBody, idempotencyKey: string): Promise<WireWalkInResult | WireWalkInDeferredResult>;
export function walkIn(body: WireWalkInBody, idempotencyKey: string): Promise<WireWalkInResult | WireWalkInDeferredResult> {
  return api("POST", "/opd/walk-in", body, idempotencyKey);
}

/**
 * RC-4 T2 — THE SECOND HALF OF A BILL-FIRST WALK-IN, and the first consumer of a route RC-1 wrote.
 *
 * `POST /opd/visits/:id/join-queue` (`encounters.ts:joinQueue`) has NO settlement gate, and that is
 * correct rather than a hole: the PAID stamp is DERIVED from `encounterFeeStatuses`, never stored,
 * so a token joined after payment reads PAID and one joined before reads UNPAID — both truthfully.
 * The discipline of "the token leaves the printer already PAID" therefore lives entirely in WHEN
 * the client calls this, which is `shouldJoinNow` in the seat. Idempotent: a replay answers the
 * existing live entry with `alreadyJoined: true`.
 */
export type WireJoinQueueResult = {
  encounter: WireEncounter; queueEntry: WireQueueEntry; tokenNo: number; sessionId: string;
  roomId: string | null; alreadyJoined: boolean;
};

/* ── FD-7 T2 — the appointment seat's rails ─────────────────────────────────────────────────── */

/**
 * RULE 1's server answer. Both ids are required by the route, and that is the privacy design rather
 * than an argument-order convenience: the clerk names the department they are routing INTO, and the
 * server answers about that department only. It never enumerates where a patient has been.
 */
export function getContinuity(
  patientId: string, departmentId: string,
): Promise<{ anchor: WireContinuityAnchor | null }> {
  return api("GET", `/opd/continuity?patientId=${encodeURIComponent(patientId)}&departmentId=${encodeURIComponent(departmentId)}`);
}

/**
 * FD-8 — THE COMPLAINT, IN THE PATIENT'S OWN WORDS. The clerk types what they were told — Hindi,
 * English or Hinglish — and the server ranks the hospital's OWN departments from it.
 *
 * The model call is SERVER-SIDE and this is why the browser has no key: the gateway credential must
 * never reach a bundle every user of the hospital can read. `source` says whether the answer came
 * from the model or the deterministic keyword table, because advice whose origin is hidden gets
 * trusted too much.
 */
export type WireTriageSuggestion = { departmentId: string; reason: string };
/** Set when the desk must NOT book: an emergency, refusing rather than ranking. See `red-flags.ts`. */
export type WireRedFlag = { reasonKey: string; matched: string };
export type WireTriage = {
  suggestions: WireTriageSuggestion[];
  source: "model" | "keywords" | "prior";
  redFlag?: WireRedFlag;
  /** #614 — absent on a red flag. Sent back on the walk-in or booking that follows. */
  triageId?: string;
};

/**
 * `names` are the patient names the desk is holding, sent so the server can MASK them out of the
 * complaint before a model is asked (`modules/opd/triage.ts`) — a name has no shape the server could
 * find on its own. They are used for nothing else.
 */
export function triage(text: string, ageYears: number | null = null, names: string[] = []): Promise<WireTriage> {
  return api("POST", "/opd/triage", {
    text,
    ...(ageYears === null ? {} : { ageYears }),
    ...(names.length === 0 ? {} : { names }),
  });
}

/** The future lane. `date` is an IST calendar date; the server refuses a slot it has already passed. */
export function getSlots(doctorId: string, date: string, departmentId?: string): Promise<{ slots: WireSlot[] }> {
  // #914 — with a department, only that department's book (a doctor who covers a second one).
  const dept = departmentId === undefined || departmentId === "" ? "" : `&departmentId=${encodeURIComponent(departmentId)}`;
  return api("GET", `/opd/slots?doctorId=${encodeURIComponent(doctorId)}&date=${encodeURIComponent(date)}${dept}`);
}

export function bookAppointment(
  body: { patientId: string; doctorId: string; slotStart: string; note?: string; mode?: "tele"; telePhone?: string; triageId?: string; departmentId?: string },
): Promise<{ appointment: WireAppointment }> {
  return api("POST", "/opd/appointments", body);
}

/** What this patient already has booked — the seat's third door, and its duplicate-booking guard. */
/** Every appointment this patient has ever held, whatever became of it — the profile's appointment history. */
export function listPatientAppointmentsAll(patientId: string): Promise<{ items: WireAppointment[] }> {
  return api("GET", `/opd/appointments?patientId=${encodeURIComponent(patientId)}`);
}
export function listPatientAppointments(patientId: string): Promise<{ items: WireAppointment[] }> {
  return api("GET", `/opd/appointments?patientId=${encodeURIComponent(patientId)}&status=booked`);
}

/** An arrival: the booking becomes a visit. Same `OpenVisitResult` the walk-in returns. */
export function checkInAppointment(appointmentId: string): Promise<WireOpenVisitResult> {
  return api("POST", `/opd/appointments/${appointmentId}/check-in`);
}

export function joinQueue(encounterId: string): Promise<WireJoinQueueResult> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/join-queue`);
}

/**
 * PLAN 07d T1 — the two cross-visit histories. `lines` is the prescription writer's persisted shape
 * read back verbatim; the reader does not reinterpret it, which is why the fields are optional here
 * rather than restated as a second, drifting copy of `RxLine`.
 */
export type WireRxHistoryLine = {
  drug: string;
  dose: string | null;
  route: string | null;
  frequency: string | null;
  durationDays: number | null;
  instructions: string | null;
  /** The ophthal line — the stored line is returned whole, so a line that has an eye carries it. */
  eye?: Eye | null;
  taper?: TaperStep[] | null;
};

export type WireRxHistoryItem = {
  prescriptionId: string;
  encounterId: string;
  serviceDate: string;
  issuedAt: string;
  doctorId: string | null;
  doctorName: string | null;
  status: string;
  version: number;
  lines: WireRxHistoryLine[];
};

export type WireVitalsHistoryItem = {
  vitalsId: string;
  encounterId: string;
  serviceDate: string;
  recordedAt: string;
  sbp: number | null;
  dbp: number | null;
  pulse: number | null;
  rr: number | null;
  spo2: number | null;
  tempC: number | null;
  glucoseMgDl?: number | null; glucoseTiming?: string | null;
  band: string;
  dangerFlags: unknown[];
  /** Consult v2 — who took it, and whether it was later corrected. Optional: an older server sends none. */
  weightKg?: number | null;
  status?: string;
  recordedByName?: string;
  amendmentReason?: string | null;
};

// ——— VD-2 T1 — the bench, the pre-stage reader, and the escalation state, on the wire ———
/**
 * VD-1 shipped these three shapes on the server (`bench.ts:46`, `prestage.ts:49`,
 * `escalation.ts:71`) and NO web type declared them — the `feeStatus` / `avgConsultMinutes` /
 * `matchedOn` finding for the fourth time. Declared here in the PR of the screen that reads them,
 * so a rail and its consumer cannot drift apart again. Dates arrive as ISO strings.
 */
export function fetchBench(filter: { departmentId?: string; doctorId?: string; serviceDate: string }): Promise<{ items: WireBenchRow[] }> {
  const qs = new URLSearchParams({ serviceDate: filter.serviceDate });
  if (filter.departmentId !== undefined) qs.set("departmentId", filter.departmentId);
  if (filter.doctorId !== undefined) qs.set("doctorId", filter.doctorId);
  return api("GET", `/opd/bench?${qs.toString()}`);
}

/** Owner 2026-10-06 — why a typed or scanned visit number is not on today's bench (`opd.queue.read`, the bench's own door). */
export function locateVisitOnBench(visitNo: string, serviceDate: string): Promise<WireVisitOnBench> {
  return api("GET", `/opd/bench/locate?visitNo=${encodeURIComponent(visitNo)}&serviceDate=${serviceDate}`);
}

/** `opd.vitals.history.read` — the last chart, the band and the carry candidates, nothing else (VD-1 D6). */
export function fetchPreStage(encounterId: string): Promise<WirePreStage> {
  return api("GET", `/opd/visits/${encodeURIComponent(encounterId)}/prestage`);
}

/** `GET /opd/cds/complete/allergen` — a rule class, or a moiety out of the formulary. */
export type WireAllergenHit = {
  term: string; kind: "class" | "moiety"; allergenClass: string | null; saltId: string | null; blocks: string[];
};

/** Gated on `patients.update` — the permission that records an allergy — so the bay can ask too. */
export function completeAllergen(q: string): Promise<{ items: WireAllergenHit[]; known: boolean }> {
  return api("GET", `/opd/cds/complete/allergen?q=${encodeURIComponent(q)}`);
}

// ——— VD-2 T2 — the capture body, the save result, and the danger-range config the tiles mirror ———
export type WireVitalsGate = { key: WireVitalKey; kind: "slipped_digit" | "shrinking_adult" | "probe_error"; value: number; suggestion?: number; message: string };
/**
 * `feeWaived` — FD-32 + the 20-Sep ruling: TRUE when this save was the emergency one AND it is what
 * opened the fee gate. The bay says so on the green banner rather than saving in silence, because
 * the person who pressed the button has just put their name on a waiver the counter and the doctor
 * will both see. Optional on the wire: an older server does not send it.
 */
export type WireVitalsSaveResult = { vitals: WireVitals; flags: WireDangerFlag[]; encounter: WireEncounter; feeWaived?: boolean };
export function postVitals(encounterId: string, body: WireVitalsPostBody): Promise<WireVitalsSaveResult> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/vitals`, body);
}

/**
 * Owner 2026-10-07 — a REVISIT where the guardian came with the reports: vitals are skipped and the
 * visit joins the doctor's line (`opd/patient-absent.ts`). The bay's grant or the front desk's.
 */
export function markPatientAbsent(
  encounterId: string, body: { relation: GuardianRelation; name?: string | null },
): Promise<{ patientAbsent: WirePatientAbsent; alreadyMarked: boolean }> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/patient-absent`, body);
}

/** #771 — undo the guardian mark: the patient is here after all; the token goes back to the bay. Same grants as the mark. */
export function undoPatientAbsent(encounterId: string): Promise<{ alreadyCleared: boolean }> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/patient-absent/undo`);
}

// ——— VD-2 T3 — the danger protocol and the bench state, on the wire ———
export type WireEscalationView = {
  entryId: string; state: WireEscalationState; escalatedAt: string | null;
  escalatedFromClass: number | null; escalationBy: string | null; cancelMsRemaining: number;
};
export function demandRecheck(encounterId: string, reading: WireEscalationReading): Promise<WireEscalationView> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/escalation/recheck`, reading);
}
export function escalateVisit(encounterId: string, reading: WireEscalationReading): Promise<WireEscalationView> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/escalation/escalate`, reading);
}
export function cancelEscalation(encounterId: string): Promise<WireEscalationView> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/escalation/cancel`, {});
}
export function fetchEscalation(encounterId: string): Promise<{ escalation: WireEscalationView | null }> {
  return api("GET", `/opd/visits/${encodeURIComponent(encounterId)}/escalation`);
}
export function setBenchState(encounterId: string, body: { state: WireBenchState | null; restMinutes?: number; note?: string }): Promise<WireBenchRow> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/bench-state`, body);
}

// ——— VD-2 T4 — amend after save ———
export function fetchVisitVitals(encounterId: string): Promise<{ items: WireVitals[] }> {
  return api("GET", `/opd/visits/${encodeURIComponent(encounterId)}/vitals`);
}
/** CLOSE pass 1 — the row a nurse may amend, she may read: `opd.vitals.record`, gated as the amend is. */
export function fetchVitalsRow(vitalsId: string): Promise<{ vitals: WireVitals }> {
  return api("GET", `/opd/vitals/${encodeURIComponent(vitalsId)}`);
}
export type WireVitalsAmendBody = WireVitalsPostBody & { reason: string };
export type WireVitalsAmendResult = { vitals: WireVitals; flags: WireDangerFlag[]; superseded: string };
export function amendVitals(vitalsId: string, body: WireVitalsAmendBody): Promise<WireVitalsAmendResult> {
  return api("POST", `/opd/vitals/${encodeURIComponent(vitalsId)}/amend`, body);
}

/* ── FD-9 — the queue read Desk One's board and its lock pill both work from ─────────────────── */

/**
 * `GET /opd/queues/summary` had NO client in this file: the shipped counter declared its own
 * `api<{ items: WireDoctorSummary[] }>(…)` inside the screen, which is how the URL and the
 * `serviceDate` default ended up living in a component. It belongs here beside every other OPD
 * read — the type has been in this file since RC-3 and only the fetcher was missing.
 *
 * `serviceDate` is REQUIRED of the caller rather than defaulted here. The server defaults it to
 * IST today, and a client-side default would be a second opinion about what "today" is, computed
 * in the browser's zone — the class of bug 18b shipped (an MWL date in UTC beside an IST time).
 */
export function listQueueSummary(serviceDate: string, departmentId?: string): Promise<{ items: WireDoctorSummary[] }> {
  const params = new URLSearchParams({ serviceDate });
  if (departmentId !== undefined && departmentId !== "") params.set("departmentId", departmentId);
  return api("GET", `/opd/queues/summary?${params.toString()}`);
}

/**
 * #660 — THE OPD DESK'S DEPARTMENT LINE, IN ONE READ. Every doctor of the department as the board's
 * summary row, each carrying the very view `GET /opd/queues` gives for that doctor (null with no
 * session today). One read per poll for the whole department — never one per doctor (the 2026-09-28
 * desk decision's load rule). `serviceDate` is the caller's, as for `listQueueSummary`.
 */
export type WireDepartmentQueueDoctor = WireDoctorSummary & { queue: WireQueueView | null };
export type WireDepartmentQueue = { departmentId: string; serviceDate: string; doctors: WireDepartmentQueueDoctor[] };
export function getDepartmentQueue(departmentId: string, serviceDate: string): Promise<WireDepartmentQueue> {
  return api("GET", `/opd/departments/${encodeURIComponent(departmentId)}/queue?${new URLSearchParams({ serviceDate }).toString()}`);
}

/**
 * FD-15 — UNDO A SEATING, SERVER-SIDE.
 *
 * `unassign` in the desk cleared the CLIENT's idea of the visit and nothing else, so the encounter
 * and its queue entry lived on: a token still on the board for a doctor the patient was no longer
 * seeing. `abandonVisit` moves the encounter to `abandoned`, cancels the live queue entry and
 * appends `visit.abandoned` with the reason — the change becomes a thing that happened rather than
 * a row nobody cleaned up.
 */
/** Spec #1025 — the department's doctors sitting today, and the one-patient change from the bay. */
export function fetchChangeDoctorOptions(encounterId: string): Promise<{ items: { id: string; displayName: string }[] }> {
  return api("GET", `/opd/visits/${encodeURIComponent(encounterId)}/change-doctor`);
}
export function changeVisitDoctor(encounterId: string, body: { toDoctorId: string; consented: boolean; reason: string }): Promise<{ toSessionId: string }> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/change-doctor`, body);
}
/** Spec #1031 — the bay's Department picker: the departments, and the doctors of one of them sitting today. */
export type ChangeDepartmentOptions = {
  currentDepartmentId: string | null;
  departments: { id: string; name: string }[];
  doctors: { id: string; displayName: string }[];
};
export function fetchChangeDepartmentOptions(encounterId: string, departmentId?: string): Promise<ChangeDepartmentOptions> {
  const q = departmentId === undefined ? "" : `?departmentId=${encodeURIComponent(departmentId)}`;
  return api("GET", `/opd/visits/${encodeURIComponent(encounterId)}/change-department${q}`);
}
export type VitalsDepartmentMove = { encounterId: string; tokenNo: number | null; departmentName: string; doctorName: string; printSlip: boolean };
export function moveDepartmentFromVitals(
  encounterId: string, body: { departmentId: string; doctorId: string; consented: boolean; reason: string },
): Promise<VitalsDepartmentMove> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/change-department`, body);
}
export function printMovedTokenSlip(encounterId: string): Promise<{ queued: boolean }> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/print-moved-token`, {});
}
export function abandonVisit(encounterId: string, reason: string): Promise<{ encounter: WireEncounter }> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/abandon`, { reason });
}

/* ══ Owner 2026-10-05 — "Wrong department — move patient" ══════════════════════════════════════ */

export type WireVisitType = "new" | "revisit" | "renewal";
export type WireMovePreview = {
  encounterId: string;
  /** `feePaise` — the server's one pricer for both sides (the fee line and the money line agree). Optional: an older server sends none. */
  from: { departmentId: string | null; doctorId: string | null; visitType: WireVisitType; feePaise?: number };
  to: { departmentId: string; visitType: WireVisitType; feePaise?: number };
  /** The bill on the visit, when there is one; `money` says what the move does with it. */
  standingInvoiceNo: string | null;
  /** Owner 2026-10-05 — what the move does with the visit's money (billing's four rules). Optional: an older server sends none. */
  money?: WireMoveMoney;
  /** May THIS person settle a fee difference as part of the move? */
  maySettleDifference?: boolean;
};
export type WireMoveMoneyKind = "none" | "zero_bill" | "transfer" | "difference" | "billing_office";
export type WireMoveMoney = {
  kind: WireMoveMoneyKind;
  invoiceId: string | null; invoiceNo: string | null;
  paidPaise: number; newFeePaise: number;
  /** newFee − paid: positive is collected now, negative stays as the patient's credit. */
  differencePaise: number;
  billingOfficeReason: "other_services" | "on_credit" | "part_paid" | "several_bills" | null;
};
export type WireMoveMoneyResult = WireMoveMoney & {
  creditNoteNo: string | null; newInvoiceId: string | null; newInvoiceNo: string | null;
  advancePaise: number; collectedPaise: number;
};
export type WireMoveTender = { mode: "cash" | "upi" | "card"; amountPaise: number; refText?: string };
export type WireDepartmentMove = {
  from: { encounter: WireEncounter; tokenNo: number | null };
  to: { encounter: WireEncounter; tokenNo: number | null; sessionId: string | null; roomId: string | null; visitType: WireVisitType };
  money?: WireMoveMoneyResult;
};
export function previewDepartmentMove(encounterId: string, departmentId: string): Promise<WireMovePreview> {
  return api("GET", `/opd/visits/${encodeURIComponent(encounterId)}/move-preview?departmentId=${encodeURIComponent(departmentId)}`);
}
export function moveVisitDepartment(
  encounterId: string, input: { departmentId: string; doctorId: string; reason: string; tenders?: WireMoveTender[] },
): Promise<WireDepartmentMove> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/move-department`, input);
}

/* ══ FD-16 — the appointment screen's two reads, both already on the server ═════════════════════ */

/**
 * ONE ROW OF THE PATIENT'S OPD HISTORY. `GET /opd/patients/:id/timeline` has existed since 07a,
 * gated on `opd.visits.read` — which `front_office` holds, deliberately: the route's own comment
 * calls this "the shape a clerk needs to answer 'when was this patient last here'". No web client
 * had ever called it.
 *
 * `diagnosis` and `icd10Code` ARE on the wire and this desk does not render them. The counter
 * screen faces a queue, and a diagnosis line readable over the patient's shoulder is a leak the
 * permission check cannot see. 07d already drew this line for prescriptions and vitals by putting
 * them behind `opd.consult`; declaring the fields and not drawing them keeps that spirit without
 * pretending the server does not send them.
 */
/* The type is declared above with the other wire shapes; only the CALLER was missing. */
export function patientTimeline(patientId: string): Promise<{ items: WireTimelineItem[] }> {
  return api("GET", `/opd/patients/${encodeURIComponent(patientId)}/timeline`);
}

/**
 * THE DAY'S BOOK for one doctor: who is expected, and in what state. The rows carry the server's
 * own patient summaries, so a confidential patient arrives as `restricted` with an alias and this
 * screen renders what it was given rather than deciding for itself.
 */
export function listDayAppointments(doctorId: string, serviceDate: string): Promise<{ items: WireAppointment[] }> {
  return api(
    "GET",
    `/opd/appointments?doctorId=${encodeURIComponent(doctorId)}&serviceDate=${encodeURIComponent(serviceDate)}`,
  );
}

/**
 * FD-18 — correct a misread visit type. The owner's billing override, built as a correction to the
 * PREMISE rather than a discount on the price, so a revisit reaches `feeServiceFor`'s free branch on
 * its own and nothing is booked as charity that was really a classification mistake.
 */
export function reclassifyVisit(
  encounterId: string, visitType: "new" | "revisit" | "renewal", reason: string,
): Promise<{ encounter: WireEncounter }> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/reclassify`, { visitType, reason });
}

/**
 * FD-19 — MOVE A BOOKING. `POST /opd/appointments/:id/reschedule` has existed since D7 and the only
 * caller was the standalone `/opd/appointments` screen — the front desk, where the patient actually
 * says "can we make it Thursday", had no way to do it.
 *
 * `doctorId` is optional and travels when the new slot belongs to somebody else, which is what makes
 * the owner's second route — find the doctor, move the patient off them — the same call as the first.
 */
export function rescheduleAppointment(
  appointmentId: string, slotStart: string, doctorId?: string, reason?: string, departmentId?: string,
): Promise<{ from: WireAppointment; to: WireAppointment }> {
  return api("POST", `/opd/appointments/${encodeURIComponent(appointmentId)}/reschedule`, {
    slotStart, ...(doctorId === undefined ? {} : { doctorId }), ...(reason === undefined || reason.trim() === "" ? {} : { reason: reason.trim() }),
    ...(departmentId === undefined || departmentId === "" ? {} : { departmentId }),
  });
}

/**
 * FD-22 — CANCEL A BOOKING. The route has existed since D7 with the same single caller the
 * reschedule had. The server demands a reason and refuses a blank one, which is why the desk asks
 * for one in the confirmation rather than sending "cancelled" and calling it an audit trail.
 */
export function cancelAppointment(appointmentId: string, reason: string): Promise<{ appointment: WireAppointment }> {
  return api("POST", `/opd/appointments/${encodeURIComponent(appointmentId)}/cancel`, { reason });
}

/**
 * ═══ FD-30 — THE TRANSCRIPTION DRAFT (OWNER RULING 2026-09-12: DRAFT THEN CONFIRM) ═══
 *
 * The scribe at the OPD door types what the doctor wrote in pen; the treating doctor taps to issue.
 * `WireRxLine` is reused verbatim rather than copied — a draft whose shape could drift from the
 * prescription's is a slip the doctor's tap would refuse for a reason nobody could see.
 */
export type WireRxDraft = {
  id: string;
  encounterId: string;
  patientId: string;
  lines: WireRxLine[];
  note: string | null;
  status: "pending" | "issued" | "discarded";
  draftedBy: string;
  draftedAt: string;
  resolvedBy: string | null;
  resolvedAt: string | null;
  issuedPrescriptionId: string | null;
};

export function fetchRxDraft(encounterId: string): Promise<{ draft: WireRxDraft | null }> {
  return api("GET", `/opd/visits/${encodeURIComponent(encounterId)}/prescription-draft`);
}

export function saveRxDraft(
  encounterId: string, body: { lines: WireRxLine[]; note?: string | null },
): Promise<WireRxDraft> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/prescription-draft`, body);
}

export function discardRxDraft(encounterId: string): Promise<{ draft: WireRxDraft | null }> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/prescription-draft/discard`, {});
}

/**
 * THE TAP. Overrides ride HERE and never on the draft: clearing an allergy conflict, a severe
 * interaction or a duplicate salt is a clinical judgement recorded against the prescriber who made
 * it, so the warnings surface at the doctor's screen and the reasons are typed there.
 */
export function issueRxDraft(
  encounterId: string,
  overrides: {
    overrides?: { lineIndex: number; substance: string; reason: string }[];
    interactionOverrides?: { lineIndex: number; reason: string; saltPair?: [string, string] }[];
    duplicateOverrides?: { lineIndex: number; reason: string; moiety?: string }[];
  } = {},
): Promise<{ prescriptionId: string; version: number; draftId: string }> {
  return api("POST", `/opd/visits/${encodeURIComponent(encounterId)}/prescription-draft/issue`, overrides);
}

// ——— Consulted on paper (owner ruling 2026-10-06) ———

/**
 * What a filed slip or a typed prescription did to the visit. `consulted` is true when the visit
 * stands consulted afterwards, whoever made it so; `outcome` says which case this was, and the
 * screens word each one (`paper.outcome.*`) rather than showing a tick that could mean any of them.
 */
export type WirePaperOutcome =
  | "marked" | "already_marked" | "doctor_completed" | "doctor_consulting"
  | "not_permitted" | "not_today" | "no_doctor" | "not_in_queue" | "abandoned" | "not_a_consultation" | "gate_refused";
export type WirePaperVerdict = {
  outcome: WirePaperOutcome; consulted: boolean; encounterId: string; visitNo: string;
  gate?: { guard: string; code: string };
};

export type WireHeldAlert = {
  kind: "allergy" | "interaction" | "duplicate" | "drug_disease" | "renal";
  hard: boolean; text: string;
  substance?: string; saltPair?: [string, string]; moiety?: string; icd10Prefix?: string;
};
export type WireLineAlerts = { lineIndex: number; alerts: WireHeldAlert[] };
export type WirePaperTest = WireAdvisedTest & { transcribedBy?: string; transcribedByName?: string | null };

export type WirePaperConsult = {
  encounterId: string; visitNo: string; serviceDate: string; status: string;
  patient: { id: string; uhid: string; name: string | null; alias: string | null; restricted: boolean; administrativeGender?: string; dob?: string | null };
  doctorId: string | null; doctorCode: string | null; doctorName: string | null;
  tokenNo: number | null;
  completedVia: string | null; paperCompletedAt: string | null; paperCompletedByName: string | null; evidenceKind: string | null;
  documents: { id: string; encounterId: string; kind: string; capturedAt: string; capturedBy: string; retakeRequestedAt?: string | null }[];
  prescription: { id: string; version: number; lines: WireRxLine[]; issuedAt: string; transcribedByName: string | null } | null;
  held: { lines: WireRxLine[]; alerts: WireHeldAlert[][]; note: string | null; draftedByName: string | null; draftedAt: string } | null;
  advisedTests: WirePaperTest[];
  /** Medicines the doctor typed on the consultation screen and never issued, on a visit then closed from paper. */
  doctorDraft?: WireRxLine[];
  confirmedAt: string | null; confirmedByName: string | null;
  /** "Ask the desk to re-check" (decision 0043): open while `doneAt` is null. Absent or null when never asked. */
  recheck?: { reason: string; askedAt: string; askedByName: string | null; doneAt: string | null; doneByName: string | null; doneNote: string | null } | null;
};

export type WireTranscription = {
  encounterId: string; visitNo: string; paper: WirePaperVerdict;
  prescription: { prescriptionId: string; version: number; lineCount: number } | null;
  held: { line: WireRxLine; alerts: WireHeldAlert[] }[];
  advisedTests: WirePaperTest[];
};

const paperVisit = (encounterId: string): string => `/opd/paper/visits/${encodeURIComponent(encounterId)}`;

export const fetchPaperVisit = (encounterId: string): Promise<WirePaperConsult> => api("GET", paperVisit(encounterId));
export const checkPaperLines = (encounterId: string, lines: WireRxLine[]): Promise<{ lines: WireLineAlerts[] }> =>
  api("POST", `${paperVisit(encounterId)}/check`, { lines });
export const transcribePaper = (
  encounterId: string, body: { lines: WireRxLine[]; advisedTests?: WireAdvisedTest[]; note?: string | null },
): Promise<WireTranscription> => api("POST", `${paperVisit(encounterId)}/transcription`, body);
export const fetchPaperConsults = (scope: "mine" | "all"): Promise<{ date: string; scope: "mine" | "all"; items: WirePaperConsult[] }> =>
  api("GET", `/opd/paper/consults?scope=${scope}`);
export const confirmPaperConsult = (encounterId: string): Promise<WirePaperConsult> =>
  api("POST", `${paperVisit(encounterId)}/confirm`, {});
export const checkPaperCorrection = (encounterId: string, lines: WireRxLine[]): Promise<{ lines: WireLineAlerts[] }> =>
  api("POST", `${paperVisit(encounterId)}/correction-check`, { lines });
export const correctPaperConsult = (
  encounterId: string, body: { lines: WireRxLine[]; reasons?: { lineIndex: number; reason: string }[] },
): Promise<WirePaperConsult> => api("POST", `${paperVisit(encounterId)}/correct`, body);
export const askPaperRecheck = (encounterId: string, reason: string): Promise<WirePaperConsult> =>
  api("POST", `${paperVisit(encounterId)}/recheck`, { reason });
export const resolvePaperRecheck = (encounterId: string, note: string | null): Promise<WirePaperConsult> =>
  api("POST", `${paperVisit(encounterId)}/recheck-done`, { note });
export const fetchPaperSentBack = (): Promise<{ items: WirePaperConsult[] }> => api("GET", "/opd/paper/sent-back");
export const reopenPaperConsult = (
  encounterId: string, body: { reason: string; voidTranscription?: boolean },
): Promise<unknown> => api("POST", `${paperVisit(encounterId)}/reopen`, body);

// ——— Consult v2 (owner, 2026-09-23) ———

export type WireExamFinding = { group: "general" | "systemic" | "local"; text: string };

/** `GET /pharmacy/doctor/stock` — sellable count per medicine; `available: null` means the pharmacy is not open (show nothing). */
export type WireDoctorStockAlternative = { medicineId: string; brandName: string; strengthLabel: string | null; available: number; unit: string };
export type WireDoctorStock = { medicineId: string; available: number | null; unit: string | null; alternatives: WireDoctorStockAlternative[] };

export async function fetchDoctorStock(medicineIds: readonly string[]): Promise<WireDoctorStock[]> {
  if (medicineIds.length === 0) return [];
  const q = new URLSearchParams({ medicineIds: [...new Set(medicineIds)].join(",") });
  return (await api<{ items: WireDoctorStock[] }>("GET", `/pharmacy/doctor/stock?${q.toString()}`)).items;
}

/** The patient reminder — a sticky note every doctor sees on every visit until it is cleared. */
export type WireReminder = { id: string; text: string; setBy: string; setByName: string; setAt: string };
export async function fetchReminder(patientId: string): Promise<WireReminder | null> {
  return (await api<{ reminder: WireReminder | null }>("GET", `/opd/patients/${patientId}/reminder`)).reminder;
}
export async function putReminder(patientId: string, text: string): Promise<WireReminder> {
  return (await api<{ reminder: WireReminder }>("PUT", `/opd/patients/${patientId}/reminder`, { text })).reminder;
}
export async function clearReminder(patientId: string): Promise<void> {
  await api("POST", `/opd/patients/${patientId}/reminder/clear`);
}

/** Consult v2 part two — the edit lease (D17), recall, and the internal referral. */
export type WireLease = { held: boolean; until: string | null; holderIsMe: boolean; tookOver: boolean };
export async function takeLease(encounterId: string, token: string, takeover = false): Promise<WireLease> {
  return api<WireLease>("POST", `/opd/visits/${encounterId}/consult/lease`, takeover ? { token, takeover: true } : { token });
}
export async function releaseLease(encounterId: string, token: string): Promise<void> {
  await api("POST", `/opd/visits/${encounterId}/consult/lease/release`, { token });
}
export async function recallToken(entryId: string): Promise<void> {
  await api("POST", `/opd/queues/entries/${entryId}/recall`);
}
export type WireReferResult = { encounterId: string; tokenNo: number; visitNo: string; visitType: string };
export async function referInternally(
  encounterId: string, body: { departmentId: string; doctorId: string; reason: string; note: string | null },
): Promise<WireReferResult> {
  return api<WireReferResult>("POST", `/opd/visits/${encounterId}/refer`, body);
}
