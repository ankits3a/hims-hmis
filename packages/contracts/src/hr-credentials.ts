import { z } from "zod";
import type { HrEmploymentType } from "./hr-staff";

/**
 * #1179 HR-1 — credentials and privileges on the HR staff record, with expiry reminders.
 *
 * Credentials live in roster's `staff_credentials` (keyed by login); privileges in `hr_privileges`
 * (keyed by the HR record). Every date is an IST calendar date (`YYYY-MM-DD`). A credential's
 * `validTo` is the date it EXPIRES: on that date it is no longer valid.
 */
export const HR_CREDENTIAL_KEYS = [
  "nmr", "smr", "nursing_council", "pharmacy_council",
  "bls", "acls", "nrp", "ventilator", "chemo",
  "pcpndt_registered", "aerb_rso",
] as const;
export type HrCredentialKey = (typeof HR_CREDENTIAL_KEYS)[number];

/** English names, for the drawer and the reminder bell. */
export const HR_CREDENTIAL_NAMES: Record<HrCredentialKey, string> = {
  nmr: "Medical registration (NMR)",
  smr: "State medical registration",
  nursing_council: "Nursing council registration",
  pharmacy_council: "Pharmacy council registration",
  bls: "BLS",
  acls: "ACLS",
  nrp: "NRP",
  ventilator: "Ventilator certificate",
  chemo: "Chemotherapy certificate",
  pcpndt_registered: "PC-PNDT registration",
  aerb_rso: "AERB RSO",
};

/** Status at a date: `not_verified` wins over expiring/valid, never over expired. */
export const HR_CREDENTIAL_STATUSES = ["valid", "expiring", "expired", "not_verified"] as const;
export type HrCredentialStatus = (typeof HR_CREDENTIAL_STATUSES)[number];
/** "Expires in N days" from this many days left, inclusive. */
export const HR_CREDENTIAL_EXPIRING_DAYS = 90;
/** The reminder thresholds, days before `validTo`. */
export const HR_CREDENTIAL_REMINDER_DAYS = [90, 60, 30] as const;

/**
 * WHO NEEDS A COUNCIL REGISTRATION (DECIDED, #1179). A grade is normalised (lowercase; spaces and
 * hyphens become `_`) and looked up here; an employment type of `resident` or `intern` also means a
 * doctor. A person in a group needs a VALID credential of ANY of its keys; anyone else needs none.
 * `jr1`–`jr3` are the roster's junior-resident grades.
 */
export const HR_CLINICAL_GROUPS = {
  doctor: {
    grades: ["professor", "associate_professor", "assistant_professor", "senior_resident", "junior_resident", "jr1", "jr2", "jr3", "medical_officer", "consultant", "intern"],
    keys: ["nmr", "smr"],
  },
  nurse: {
    grades: ["nursing_superintendent", "deputy_nursing_superintendent", "ward_sister", "staff_nurse", "gnm", "anm"],
    keys: ["nursing_council"],
  },
  pharmacist: { grades: ["pharmacist"], keys: ["pharmacy_council"] },
} as const satisfies Record<string, { grades: readonly string[]; keys: readonly HrCredentialKey[] }>;
export type HrClinicalGroup = keyof typeof HR_CLINICAL_GROUPS;

export function normaliseGrade(grade: string): string {
  return grade.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** The clinical group a person's grade or employment type puts them in, or null. */
export function clinicalGroupOf(grade: string | null | undefined, employmentType: HrEmploymentType | string | null | undefined): HrClinicalGroup | null {
  if (grade !== null && grade !== undefined && grade.trim() !== "") {
    const g = normaliseGrade(grade);
    for (const [group, def] of Object.entries(HR_CLINICAL_GROUPS) as [HrClinicalGroup, { grades: readonly string[] }][]) {
      if (def.grades.includes(g)) return group;
    }
  }
  if (employmentType === "resident" || employmentType === "intern") return "doctor";
  return null;
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const hrCredentialBody = z.object({
  credentialKey: z.enum(HR_CREDENTIAL_KEYS),
  reference: z.string().trim().min(1).max(120),
  validFrom: isoDate,
  /** The date it expires. Absent: it never does (a council registration). */
  validTo: isoDate.optional(),
}).strict();
export type HrCredentialBody = z.infer<typeof hrCredentialBody>;

export const hrPrivilegeBody = z.object({
  procedure: z.string().trim().min(1).max(120),
  grantedOn: isoDate,
}).strict();
export type HrPrivilegeBody = z.infer<typeof hrPrivilegeBody>;

export const hrPrivilegeWithdrawBody = z.object({ reason: z.string().trim().min(1).max(200) }).strict();
export type HrPrivilegeWithdrawBody = z.infer<typeof hrPrivilegeWithdrawBody>;

/** The list filters HR-1 adds to `GET /hr/staff`. */
export const HR_CREDENTIAL_FILTERS = ["expired", "expiring", "missing", "unverified"] as const;
export type HrCredentialFilter = (typeof HR_CREDENTIAL_FILTERS)[number];

type Who = { userId: string; name: string } | null;

export type HrCredentialView = {
  id: string; credentialKey: HrCredentialKey; name: string; reference: string;
  validFrom: string; validTo: string | null;
  verifiedAt: string | null; verifiedBy: Who; addedBy: Who;
  status: HrCredentialStatus;
  /** Days from `asOf` to `validTo`, when the credential has an end date and has not expired. */
  daysLeft: number | null;
  /** The newest credential of its key: an older one, renewed, is history. */
  current: boolean;
};
export type HrCredentialsReply = {
  asOf: string;
  /** The record has no login, so it can hold no credentials yet. */
  needsLogin: boolean;
  clinicalGroup: HrClinicalGroup | null;
  /** In a clinical group with no valid credential of a needed key on `asOf`. */
  missingRegistration: boolean;
  credentials: HrCredentialView[];
};

export type HrPrivilegeView = {
  id: string; procedure: string; grantedOn: string; grantedBy: Who; reviewDueOn: string;
  /** Not withdrawn, and the review falls within 60 days of `asOf` (or is past). */
  reviewDue: boolean;
  withdrawnOn: string | null; withdrawnReason: string | null; withdrawnBy: Who;
};
export type HrPrivilegesReply = { asOf: string; privileges: HrPrivilegeView[] };
/** A privilege's review falls this many years after it is granted. */
export const HR_PRIVILEGE_REVIEW_YEARS = 3;
/** "Review due" reaches this many days ahead. */
export const HR_PRIVILEGE_REVIEW_DUE_DAYS = 60;
