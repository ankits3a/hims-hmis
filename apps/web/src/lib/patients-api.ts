import { api, ApiError } from "./api";

/**
 * RC-3 T4 — THE WEB'S DECLARATION OF `GET /patients/search`, AND THE FIRST ONE TO CARRY `matchedOn`.
 *
 * ═══ WHY THIS MODULE EXISTS AT ALL ═══
 *
 * `matchedOn` shipped in RC-1 T4 and, measured this task, is **not declared in any web type**:
 * `patient-picker.tsx:17`, `registration-desk.tsx:16` and `merge-review.tsx:8` each declare their
 * own private `SearchHit`, all three identical, all three missing the field. The server has been
 * sending it over the wire the whole time — `patients.controller.ts:227` returns
 * `searchPatients(...)` as `unknown[]`, so nothing strips it; three copies of a narrow type simply
 * dropped it on the floor at the type boundary.
 *
 * Three private copies of one wire shape is how a field goes unnoticed for two phases, so the shape
 * gets ONE public home here. The three shipped screens are NOT migrated onto it in this phase —
 * D1 freezes them, and rewriting a proven search box in a wiring phase would put a refactor and a
 * first consumer in one diff. That residual duplication is recorded rather than silently left; it
 * is RC-4's, in the task that deletes one of the two counters.
 *
 * ═══ `dob` IS A STRING HERE AND A `Date` THERE ═══
 *
 * `PatientSearchResult.dob` is `Date | null` in `apps/core/src/modules/patients/search.ts:20`. It
 * arrives as a JSON string. This is the WIRE type, so it says string — the same choice the three
 * private copies already made, and the reason they are transcribed rather than imported.
 */

/**
 * The lanes the server's predicate is built of, named identically to `MatchLane` in
 * `apps/core/src/modules/patients/search.ts:27`. They are derived from the SAME SQL fragments the
 * `WHERE` is built from, per row — never a JS re-derivation that could drift from what matched.
 */
export type WireMatchLane = "uhid" | "mobile" | "name";

export type WirePatientHit = {
  id: string;
  uhid: string;
  name: string;
  phone: string | null;
  administrativeGender: string;
  dob: string | null;
  isConfidential: boolean;
  hasPhoto: boolean;
  /**
   * FD-11 — the two fields that tell two people of the same name apart. `registeredOn` is an ISO
   * string here and a `Date` on the server, for the same reason `dob` is (see above).
   */
  district: string | null;
  registeredOn: string;
  /**
   * Owner 2026-10-23 — the guardian, the counter's next tell-apart (`guardiansOfHits` on the
   * server says which link). `relation` is null for the registration's father / husband name.
   * Optional: only `GET /patients/search` sends it, not the duplicate-check candidates.
   */
  guardian?: { name: string; relation: string | null } | null;
  /** RC-1 T4 / D6 — WHY this row matched. Rendered as reasons; see `matchReasonKeys`. */
  matchedOn: WireMatchLane[];
};

/**
 * D6 — MATCH REASONS, NEVER A SCORE, AND THIS FUNCTION IS WHERE THAT RULING IS ENFORCEABLE.
 *
 * The owner's design ruling, recorded in `desk-one.html`'s own legend: *"search results say what
 * matched (same mobile), never a confidence percentage; a clerk can act on a reason, not on 87%."*
 * A percentage invites a clerk to treat 87% as nearly-certain and pick the top row; "same mobile"
 * tells them the one thing they can go and check with the person standing in front of them.
 *
 * It returns KEYS, not sentences, so the ruling is asserted against a list the test can enumerate
 * exhaustively rather than against rendered prose in one language.
 *
 * ═══ THE EMPTY CASE IS REAL AND IT IS NOT AN ERROR ═══
 *
 * `laneFor` in `search.ts:240` returns a literal `false` for any lane the parsed query did not
 * build a condition for, so `matchedOn` is `[]` for any row that reached the result set by some
 * route other than the three lanes. The desk still has to render that row, and it must not render
 * it with NO explanation beside rows that have one — an unexplained row next to explained ones
 * reads as a stronger match, which is the confidence-ranking this ruling exists to forbid. It says
 * "on file", which is what the design does and what is true.
 */
export function matchReasonKeys(matchedOn: readonly WireMatchLane[]): string[] {
  if (matchedOn.length === 0) return ["registrationCounter.find.reason.onFile"];
  return matchedOn.map((lane) => `registrationCounter.find.reason.${lane}`);
}

/**
 * ═══ FD-11 — A REASON EVERY ROW SHARES IS NOT A REASON ═══
 *
 * FOUND BY LOOKING. A search for "Ramesh" returned eight rows, and all eight wore the same mint
 * `same name` chip. A chip that appears on every row carries no information at all: it is the
 * answer to a question nobody asked, occupying the width where the thing that DOES tell the rows
 * apart should be. Worse, it reads as corroboration — eight rows each asserting a match.
 *
 * The D6 ruling this must not break is that an unexplained row never sits beside an explained one,
 * because the unexplained one then reads as the stronger match. That ruling is about rows differing
 * from EACH OTHER, so it is preserved exactly: the reasons are shown when they differ across the
 * result set and hidden when every row carries the identical set. All or none, never some.
 *
 * A single hit keeps its reason — with nothing to compare against, "same mobile" still tells the
 * clerk the one thing they can go and check with the person in front of them.
 */
export function matchReasonsDiscriminate(hits: readonly { matchedOn: WireMatchLane[] }[]): boolean {
  if (hits.length < 2) return true;
  const signature = (h: { matchedOn: WireMatchLane[] }): string => matchReasonKeys(h.matchedOn).join("|");
  const first = signature(hits[0]!);
  return hits.some((h) => signature(h) !== first);
}

/**
 * Owner 2026-10-23 — the word in front of the guardian's name on a counter hit. A woman's spouse
 * reads "Husband", as on her prescription (#942), and a man's "Wife". The registration's father /
 * husband box records no relation, so it reads "Father/Husband" rather than guessing.
 */
export function guardianRelationKey(relation: string | null, administrativeGender: string): string {
  const base = "registrationCounter.find.guardian";
  if (relation === null) return `${base}.fatherHusband`;
  if (relation !== "spouse") return `${base}.${relation}`;
  const g = administrativeGender.toLowerCase();
  return `${base}.${g.startsWith("f") ? "husband" : g.startsWith("m") ? "wife" : "spouse"}`;
}

/**
 * #1212 — THE ONE LABEL for a guardian's relation, wherever a desk prints it (the search row, the
 * preview, the opened file). Every relation the registration form and the "Who came?" sheet offer
 * has an en + hi label under `registrationCounter.find.guardian`; a value outside them (an older
 * import, a new server value) reads with its first letter capitalised — "Nephew", never "nephew".
 */
export function guardianRelationLabel(
  t: (key: string, options: { defaultValue: string }) => string,
  relation: string | null,
  administrativeGender: string,
): string {
  const raw = (relation ?? "").replace(/_/g, " ").trim();
  const fallback = raw === "" ? "" : raw.charAt(0).toUpperCase() + raw.slice(1);
  return t(guardianRelationKey(relation, administrativeGender), { defaultValue: fallback });
}

/**
 * The seat's find. `limit` is the server's own cap language (`max(50)`); eight is what a counter
 * screen can show without scrolling, and a ninth row at a desk is a scroll a clerk does not do.
 */
export async function searchPatients(q: string, limit = 8): Promise<WirePatientHit[]> {
  const { items } = await api<{ items: WirePatientHit[] }>(
    "GET", `/patients/search?q=${encodeURIComponent(q)}&limit=${limit}`,
  );
  return items;
}

/**
 * VD-2 T1 — the scanner door. The card payload is `q1.<patientId>.<uhid>.<qrVersion>.<sig>`
 * (`patients/qr.ts:15`); a keyboard-wedge scanner types it into whatever field has focus and
 * presses Enter, so the bay's identify box receives it exactly as a typed token would arrive.
 * A failed scan is a domain answer (`ok: false`) on HTTP 200, never a thrown transport error.
 */
export type WireQrVerifyResult =
  | { ok: true; patient: { id: string; uhid: string; name: string; administrativeGender: string; dob: string | null } }
  | { ok: false; reason: "malformed" | "invalid_signature" | "stale_version" | "unknown_patient" };
export function verifyQrScan(payload: string): Promise<WireQrVerifyResult> {
  return api("POST", "/patients/qr/verify", { payload });
}

/* ── FD-9 — registration, as a counter act ───────────────────────────────────────────────────── */

/**
 * REGISTRATION ENDS AT THE UHID (the FD-8 ruling), which makes `POST /patients` the route the front
 * desk creates patients through — not `POST /opd/walk-in`'s embedded `register`, whose body also
 * demands a department and a doctor and so forced the appointment decision into the enrolment form.
 *
 * `sex` and not `administrativeGender`: the counter captures ONE of the two, and the server defaults
 * the legal marker from it (22c-A DD4). A client that sent both would be inventing an answer to a
 * question nobody at the desk was asked.
 */
export type WireRegisterBody = {
  name: string;
  sex: "male" | "female" | "other" | "unknown";
  phone?: string;
  ageYears?: number;
  /** A baby's age: `3m` sends `ageYears: 0, ageMonths: 3` (`ageBodyOf`). */
  ageMonths?: number;
  ageDays?: number;
  dob?: string;
  addressLine?: string;
  /**
   * DD8 — the clerk SAW the near matches and is registering anyway. Sent only after the warning has
   * been rendered; sending it unconditionally would delete the check while leaving its code in place.
   */
  acknowledgedDuplicates?: boolean;
  /* ═══ FD-12 — the rest of the record, every field optional so the fast path is unchanged ═══ */
  altPhone?: string;
  title?: string;
  fatherHusbandName?: string;
  maritalStatus?: string;
  bloodGroup?: string;
  language?: "hi" | "en";
  district?: string;
  stateName?: string;
  pincode?: string;
  abhaNumber?: string;
  abhaAddress?: string;
  abhaVerificationStatus?: "none" | "self_declared" | "verified";
  nationality?: string;
  nationalIdType?: string;
  /** The clerk types what is printed on the card; the server keeps only the last four digits. */
  nationalIdMasked?: string;
  religion?: string;
  occupation?: string;
  monthlyIncomePaise?: number;
  legacyUhid?: string;
  isConfidential?: boolean;
  /**
   * FD-25 — THE FIELD WHOSE ABSENCE MADE `isConfidential` A 400 AT THE COUNTER.
   *
   * `registration.ts` throws `alias_required` when `isConfidential` arrives without one, and this
   * type did not declare `alias`, so no caller could send it and no compiler could say why. Ticking
   * the confidential box on Desk One failed for every clerk who ever tried it. The server has
   * accepted `alias` (`patients.controller.ts`, `z.string().max(200).optional()`) since the column
   * existed; only the client half was missing.
   */
  alias?: string;
  /** A VIP, a staff member, a legal matter. Recorded beside the seal, not inferred from it. */
  sensitiveContext?: boolean;
  promotionalOptIn?: boolean;
  referredBySource?: string;
  referredByName?: string;
  referredByPhone?: string;
  referredBySpeciality?: string;
  guardian?: {
    name: string;
    relationship: "father" | "mother" | "spouse" | "sibling" | "legal_guardian" | "other";
    phone?: string;
    idType?: "aadhaar" | "pan" | "voter_id" | "other";
    idNumberMasked?: string;
    /**
     * ═══ FD-25 — WHAT THE GUARDIAN MAY DO, AND WHY IT IS FOUR SWITCHES AND NOT ONE ═══
     *
     * The server has stored all four since the guardians table existed and accepted all four on
     * this route; NOTHING HAS EVER SENT ONE. Every guardian in the database therefore holds the
     * column defaults — and the defaults are not what a counter would choose: `consents` defaults
     * TRUE and `dsr` (records) defaults FALSE, whereas the signed-off artboard puts messages and
     * bills on, consents and records OFF.
     *
     * That difference is the whole point of the control. Consent to treat a child is not the same
     * authority as paying their bill, and a form that collapses them into one tick has decided a
     * DPDP §9 question by omission. So the four travel EXPLICITLY, always — never left to a
     * default — and the screen's initial pills must agree with what gets posted.
     */
    authorityMessages?: boolean;
    authorityBills?: boolean;
    authorityConsents?: boolean;
    authorityDsr?: boolean;
  };
  coverages?: {
    kind: "pmjay" | "insurance" | "tpa" | "corporate" | "cghs" | "esic" | "other";
    payerName?: string;
    tpaName?: string;
    policyNumber?: string;
    cardNumber?: string;
    beneficiaryId?: string;
    employeeId?: string;
    planClass?: string;
    validFrom?: string;
    validTo?: string;
    verificationStatus?: "self_declared" | "card_seen" | "verified";
  }[];
};

/**
 * FD-12 — what this hospital can honestly offer for ABHA right now. Asked once, before the buttons
 * are drawn, so the counter never shows a live-looking control that only fails when pressed.
 */
export type WireAbhaCapability = {
  configured: boolean;
  canRecord: boolean;
  canCreate: boolean;
  canVerify: boolean;
  /** ABDM S1 — the counter's scan-and-share QR and pending list. Absent from a pre-S1 server: read as false. */
  canScanShare?: boolean;
  reason: string;
};

export function abhaCapability(): Promise<WireAbhaCapability> {
  return api("GET", "/patients/abha/capability");
}

/**
 * The row the server allocated, as `PatientRow`. Only the fields the desk shows are declared.
 *
 * `dob` is among them because the server DERIVES it: a counter sends `ageYears` (nobody at a window
 * knows their date of birth), and `registration.ts:87` turns that into a dob marked estimated. A
 * client that did not read it back would show the person it had just registered with no age at all,
 * which is what the first version of Desk One did — measured on the running preview.
 */
export type WireRegisterResult = {
  patient: { id: string; uhid: string; name: string; dob: string | null; phone: string | null; addressLine: string | null };
};

export function registerPatient(body: WireRegisterBody): Promise<WireRegisterResult> {
  return api("POST", "/patients", body);
}

/**
 * The near-matches a refused registration carries, under `detail.candidates`. Same shape and the
 * same `matchReasonKeys` the search row renders, so a candidate says WHY it is one.
 */
export function duplicateCandidates(e: unknown): WirePatientHit[] | null {
  if (!(e instanceof ApiError)) return null;
  const body = e.body as { code?: string; detail?: { candidates?: unknown } } | null;
  if (body?.code !== "duplicate_suspected") return null;
  const candidates = body.detail?.candidates;
  return Array.isArray(candidates) ? (candidates as WirePatientHit[]) : null;
}

/* ══ FD-14 — THE PATIENT'S PHOTO ════════════════════════════════════════════════════════════════ */

/**
 * The server caps the stored image at 512,000 bytes and refuses anything larger with
 * `photo_too_large`, whose message says in as many words that "the client must downscale". So the
 * client downscales — see `downscaleToDataUrl` — and this function only carries what it is given.
 */
export const PHOTO_MAX_BYTES = 512_000;

export function putPatientPhoto(patientId: string, imageBase64: string): Promise<unknown> {
  return api("PUT", `/patients/${encodeURIComponent(patientId)}/photo`, { imageBase64 });
}

/** A slip or report photographed against a patient (FD, `/opd/slips`). `kind` is the server's vocabulary. */
export type WirePatientDocument = {
  id: string; encounterId: string | null; kind: string; mimeType: string; byteSize: number; note: string | null; capturedBy: string; capturedAt: string;
};
export async function listPatientDocuments(patientId: string): Promise<WirePatientDocument[]> {
  const { items } = await api<{ items: WirePatientDocument[] }>("GET", `/patients/${patientId}/documents`);
  return items;
}
/** The bytes. Opening one writes a PHI-access row against the reader, on the server. */
export function getPatientDocument(documentId: string): Promise<{ mimeType: string; imageBase64: string }> {
  return api("GET", `/patients/documents/${documentId}`);
}

/**
 * DESK-FIXES F — `null` is "this patient has no photo" (the route answers 204, an ordinary answer
 * rather than a 404 the console paints red per patient). A 404 still means the patient is unknown
 * or not visible to this reader, and rejects as before.
 */
export function getPatientPhoto(patientId: string): Promise<{ mimeType: string; imageBase64: string } | null> {
  return api("GET", `/patients/${encodeURIComponent(patientId)}/photo`);
}

/* ══ FD-25 — THE PATIENT'S PAYER ARRANGEMENTS, READABLE FOR THE FIRST TIME ═══════════════════════ */

/**
 * `patient_coverages` has been WRITE-ONLY since FD-12: registration collects an entitlement at the
 * counter, writes it in the patient's own transaction, and nothing has ever read one back. This is
 * the read, and it is what lets the billing counter's Corporate/TPA card say "East Central Railway ·
 * employee 41129" instead of guessing.
 *
 * On `patients.read` — a coverage is a fact about the PATIENT that billing consumes, not a fact
 * about a bill — and every call that returns anything writes one `patient.coverage` PHI-access row.
 */
export type WireCoverage = {
  id: string;
  kind: "pmjay" | "insurance" | "tpa" | "corporate" | "cghs" | "esic" | "other";
  payerName: string | null;
  tpaName: string | null;
  policyNumber: string | null;
  cardNumber: string | null;
  beneficiaryId: string | null;
  employeeId: string | null;
  planClass: string | null;
  sumInsuredPaise: number | null;
  validFrom: string | null;
  validTo: string | null;
  verificationStatus: "self_declared" | "card_seen" | "verified";
};

export function listCoverages(patientId: string): Promise<{ items: WireCoverage[] }> {
  return api("GET", `/patients/${encodeURIComponent(patientId)}/coverages`);
}

/**
 * ═══ THE ALLERGY REGISTER, AS EVERY SEAT SHOULD READ IT ═══
 *
 * `patient_allergies` is APPEND-ONLY: a correction is a `status` of `entered_in_error`, never a
 * delete, and `GET /patients/:id/allergies` returns every row. So the filter is the caller's
 * responsibility on every surface, and getting it wrong prints an allergen the hospital has
 * formally retracted — `render.ts` calls that "the safety-critical line on the page".
 *
 * `activeAllergies` exists so that filter is written ONCE. Three screens had each declared their
 * own `AllergyRow` and their own filter before this (patient-detail, opd-consult, and the
 * prescription renderer's server-side twin); this is the shared shape, and new callers take it
 * rather than minting a fourth.
 */
export type WireAllergy = {
  id: string;
  substance: string;
  reaction: string | null;
  severity: "mild" | "moderate" | "severe" | null;
  status: "active" | "entered_in_error";
};

export function listAllergies(patientId: string): Promise<{ items: WireAllergy[] }> {
  return api("GET", `/patients/${encodeURIComponent(patientId)}/allergies`);
}

/** ACTIVE only — see the type's header. A retracted row is history, never a warning. */
export function activeAllergies(items: readonly WireAllergy[] | undefined): WireAllergy[] {
  return (items ?? []).filter((a) => a.status === "active");
}

/**
 * `source` names WHERE the hospital learnt it, and the bay is not registration: a nurse asking the
 * patient at the vitals desk is a different provenance from a clerk copying a form, and the column
 * exists to keep them apart.
 */
export function addAllergy(
  patientId: string,
  body: {
    substance: string; reaction?: string; severity: "mild" | "moderate" | "severe";
    /* The server's own enum (`allergyBody`), which already named the bay before a bay could use it. */
    source: "registration" | "vitals" | "consult";
    /* The coded allergen — sent only when the seat PICKED it from `completeAllergen`. */
    saltId?: string | null; allergenClass?: string | null;
  },
): Promise<unknown> {
  return api("POST", `/patients/${encodeURIComponent(patientId)}/allergies`, body);
}
