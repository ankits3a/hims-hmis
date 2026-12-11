import { z } from "zod";

/**
 * #1185 HR-7 — the occupational health register: hepatitis B doses and titres, needle-stick and splash
 * exposures with PEP, and the yearly health check. Everything under `/hr/occhealth/…` needs
 * `hr.occhealth.manage` (the staff health doctor alone); `POST /hr/exposures/report` is any signed-in
 * person whose login is linked to a staff record.
 *
 * Dates are IST calendar dates (`YYYY-MM-DD`); `occurredAt`, `pepStartedAt` and `reportedAt` are ISO instants.
 */
export const HR_HEPB_DOSES = ["1", "2", "3", "booster"] as const;
export type HrHepbDose = (typeof HR_HEPB_DOSES)[number];

export const HR_HEPB_STATUSES = ["not_started", "in_progress", "titre_due", "immune", "titre_low"] as const;
export type HrHepbStatus = (typeof HR_HEPB_STATUSES)[number];
export const HR_HEPB_STATUS_WORDS: Record<HrHepbStatus, string> = {
  not_started: "Not started", in_progress: "In progress", titre_due: "Titre due", immune: "Immune", titre_low: "Titre low (re-vaccinate)",
};
/** A titre of this many mIU/mL or more means immune. */
export const HR_HEPB_IMMUNE_MIU = 10;

export const HR_EXPOSURE_KINDS = ["needle_stick", "splash", "other"] as const;
export type HrExposureKind = (typeof HR_EXPOSURE_KINDS)[number];
export const HR_EXPOSURE_KIND_WORDS: Record<HrExposureKind, string> = { needle_stick: "Needle-stick", splash: "Splash", other: "Other" };

export const HR_PEP_BANDS = ["within_2h", "2_to_72h", "over_72h"] as const;
export type HrPepBand = (typeof HR_PEP_BANDS)[number];
export const HR_PEP_BAND_WORDS: Record<HrPepBand, string> = { within_2h: "within 2 h", "2_to_72h": "2–72 h", over_72h: "over 72 h" };

export const HR_FOLLOW_UPS = ["6w", "3m", "6m"] as const;
export type HrFollowUp = (typeof HR_FOLLOW_UPS)[number];

export const HR_CHECK_OUTCOMES = ["fit", "fit_with_advice", "referred"] as const;
export type HrCheckOutcome = (typeof HR_CHECK_OUTCOMES)[number];
export const HR_CHECK_OUTCOME_WORDS: Record<HrCheckOutcome, string> = { fit: "Fit", fit_with_advice: "Fit with advice", referred: "Referred" };

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const instant = z.string().datetime({ offset: true });

/** `POST /hr/occhealth/staff/:id/hepb-doses`. */
export const hrHepbDoseBody = z.object({ dose: z.enum(HR_HEPB_DOSES), givenOn: isoDate }).strict();
export type HrHepbDoseBody = z.infer<typeof hrHepbDoseBody>;

/** `POST /hr/occhealth/staff/:id/titres`. Anti-HBs in mIU/mL. */
export const hrTitreBody = z.object({ valueMiu: z.number().nonnegative().max(100_000), testedOn: isoDate }).strict();
export type HrTitreBody = z.infer<typeof hrTitreBody>;

/** `POST /hr/occhealth/staff/:id/checks`. No clinical notes: those stay in the patient record. */
export const hrHealthCheckBody = z.object({ doneOn: isoDate, outcome: z.enum(HR_CHECK_OUTCOMES) }).strict();
export type HrHealthCheckBody = z.infer<typeof hrHealthCheckBody>;

/** `POST /hr/occhealth/exposures/:id` — the doctor's update; at least one field. */
export const hrExposureUpdateBody = z.object({
  sourceKnown: z.boolean().optional(),
  pepStartedAt: instant.optional(),
  fu6wDoneOn: isoDate.optional(),
  fu3mDoneOn: isoDate.optional(),
  fu6mDoneOn: isoDate.optional(),
}).strict().refine((b) => Object.keys(b).length > 0, { message: "nothing to update" });
export type HrExposureUpdateBody = z.infer<typeof hrExposureUpdateBody>;

/** `POST /hr/exposures/report` — any linked login, about themselves. */
export const hrExposureReportBody = z.object({ occurredAt: instant, kind: z.enum(HR_EXPOSURE_KINDS) }).strict();
export type HrExposureReportBody = z.infer<typeof hrExposureReportBody>;
/** The report's whole reply: nothing about the register comes back to the reporter. */
export type HrExposureReportReply = { id: string; reportedAt: string };

export type HrOccPerson = { staffId: string; fullName: string; staffCode: string; departmentName: string | null };

export type HrHepbView = {
  status: HrHepbStatus;
  /** The next dose's or the titre's due date; null when nothing is due. */
  nextDueOn: string | null;
  /** Doses 1–3 with the date each is due on the 0, 1, 6 month schedule (null before dose 1) and the date given. */
  schedule: { dose: "1" | "2" | "3"; dueOn: string | null; givenOn: string | null }[];
  doses: { id: string; dose: HrHepbDose; givenOn: string }[];
  titres: { id: string; valueMiu: number; testedOn: string }[];
};
export type HrExposureView = {
  id: string; occurredAt: string; kind: HrExposureKind; sourceKnown: boolean | null; pepStartedAt: string | null;
  pepDelayMinutes: number | null; pepBand: HrPepBand | null; reportedAt: string;
  followUps: { key: HrFollowUp; dueOn: string; doneOn: string | null }[];
};
export type HrChecksView = { nextDueOn: string; overdue: boolean; items: { id: string; doneOn: string; outcome: HrCheckOutcome }[] };

/** `GET /hr/occhealth/staff/:id?asOf=` — and the reply of every doctor's write. */
export type HrOccHealthRegister = HrOccPerson & { asOf: string; hepb: HrHepbView; exposures: HrExposureView[]; checks: HrChecksView };

/** `GET /hr/occhealth/due?asOf=` — due on or before `asOf` + 14 days (hepatitis B, titre, follow-ups); checks only once past due. */
export type HrOccHealthDue = {
  asOf: string;
  /** Everyone not left, by name: the doctor opens anyone's register from here (a first dose, a check). */
  people: HrOccPerson[];
  hepbDue: (HrOccPerson & { dose: "2" | "3"; dueOn: string })[];
  titreDue: (HrOccPerson & { dueOn: string })[];
  exposureFollowUpsDue: (HrOccPerson & { exposureId: string; followUp: HrFollowUp; dueOn: string })[];
  checksOverdue: (HrOccPerson & { dueOn: string })[];
};

/**
 * #1205 — `GET /hr/me/health?asOf=`: the caller's OWN due dates, dates only. Each is due on or before `asOf` +
 * 14 days (the doctor's due-list window), or already past: the next hepatitis B dose, the titre, each exposure
 * follow-up not yet done (earliest first), the yearly health check. Never a result, a titre value, a status word,
 * the kind or source of an exposure, or anybody else's. A login with no staff record reads `{ linked: false }`.
 */
export const hrMeHealthReply = z.discriminatedUnion("linked", [
  z.object({ linked: z.literal(false) }).strict(),
  z.object({
    linked: z.literal(true),
    asOf: isoDate,
    hepbDoseDueOn: isoDate.nullable(),
    titreDueOn: isoDate.nullable(),
    exposureFollowUpsDueOn: z.array(isoDate),
    healthCheckDueOn: isoDate.nullable(),
  }).strict(),
]);
export type HrMeHealthReply = z.infer<typeof hrMeHealthReply>;
