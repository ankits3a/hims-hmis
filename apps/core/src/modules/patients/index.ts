/**
 * THE cross-module interface of the patients module (spec §4). Later modules import from
 * here or consume events — never internals; the module-isolation lint rule enforces it.
 * Everything else in this folder is private.
 */
export { patientsManifest } from "./manifest";
// #653 — the approvals → patients hook: a refused merge closes its request at refusal time.
export { PATIENTS_APPROVAL_REJECTED_CONSUMER, approvalRejectedConsumer } from "./approval-consumer";
export { PatientsModule } from "./patients.module";
export { getPatient, registerPatient, resolvePatientId, updatePatient } from "./registration";
/** ER lane 4 (#811) — the one writer of the `brought_dead` death kind (no MCCD); the ER's `record_brought_dead` calls it. */
export { recordBroughtDeadDeath, recordErDeath } from "./brought-dead";
/**
 * ABDM S0 — the ONE writer of `abha_verification_status = 'verified'`. Reached by no route; the abdm
 * module's S1 handlers call it after ABDM has answered. The counter paths refuse `verified`.
 */
export { ABDM_ACTOR, recordAbhaVerifiedByAbdm } from "./abha-verified";
/**
 * ABDM S1 — taking ABDM's name, date of birth and gender at the link (through `updatePatient`, with
 * the lock's one key — the key itself is NOT exported), and the one-ABHA-one-patient lookup the abdm
 * module uses to tell a clerk which record already holds an ABHA.
 */
export { ABDM_EVIDENCE_REF, acceptAbdmDemographics } from "./abha-verified";
export { abhaAlreadyLinked, findAbhaHolder, holderUhidVisibleTo } from "./abha-holders";
export type { AbhaHolder } from "./abha-holders";
export type { CoverageInput, GuardianInput, PatientPatch, PatientRow, RegisterPatientInput } from "./registration";
export { getPatientSummaries, listMergedLoserIds } from "./registration"; // Plan 07 read helpers
export type { PatientSummary } from "./registration";
/**
 * FD-25 — the read that makes `patient_coverages` not write-only. See the file's header for what
 * that meant: registration has been collecting policy numbers at the counter since FD-12 and the
 * product could not show one to anybody afterwards.
 */
export { coverageSumInsuredPaise, listPatientCoverages } from "./coverages";
export type { CoverageRow } from "./coverages";
/**
 * `addAllergy` is exported for 18a-iii T2: a contrast reaction writes the patient's allergy in the
 * same transaction as the reaction record (D2), and it does so through this seam rather than by
 * reaching for `patient_allergies` directly — the write must carry `allergy.recorded` and the
 * patient-is-canonical check, and a second INSERT site would carry neither.
 */
export { addAllergy, listAllergies } from "./allergies";
export type { AllergyRow } from "./allergies";
export { searchPatients, visiblePatientIds } from "./search";
/**
 * PHARMACY P19 — a walk-in sale of a Schedule H drug files the outside prescription's photo on the
 * customer's record, in the sale's own transaction. One writer of `patient_documents`, reached
 * through this seam, rather than a second INSERT in the pharmacy.
 */
export { captureDocument, registerDocumentCapturedHook } from "./documents";
export type { DocumentCapturedHook } from "./documents";
// PHARMACY P6 — the controlled hand-over checks the retained prescription is this patient's document.
export { listDocuments } from "./documents";
/* UX-AUDIT 2026-09-28 · BOARD — the OPD slip desk's day reads what is filed per visit; the doctor asks for a retake. */
export { documentsForEncounters, requestDocumentRetake } from "./documents";
export type { EncounterDocument } from "./documents";
export type { MatchLane, PatientSearchResult } from "./search";
/** FD-8 — the near-match probe, shared by `POST /patients` and the walk-in. */
export { nearMatches } from "./duplicates";
export type { DuplicateCandidate } from "./duplicates";
/** FD-34 — the family a shared mobile makes: derived, symmetric, never a stored household. */
export { LINKED_CAP, linkedPatients } from "./linked";
export type { LinkedPatientRow, LinkedPatients } from "./linked";
export { NO_AUTHORITY, effectiveGuardianAuthority, guardiansWithAuthority, sweepGuardianMajority } from "./guardians";
export type { GuardianAuthority, GuardianRow } from "./guardians";
/**
 * PLAN 15 T5 / A1 — `verifyQrScan` JOINS THIS INDEX. A second one-line cross-module widening with a
 * reason: the mini-OT's holding verification IS a QR scan against a wristband, and it is the same
 * act `patients.controller.ts` already performs at the desk. Reaching into `./qr` would be the §4
 * violation; re-implementing the signature check in the OT module would be a second answer to "is
 * this card genuine", which is the one question that must have exactly one.
 */
/* FD-25 — `displayNameForRelease` is the PAPER answer and joins its siblings deliberately: see
   `display-name.ts` for why there are two and which surfaces may ask the wider one. */
export { displayName, displayNameFor, displayNameForRelease } from "./display-name";
export type { NameablePatient } from "./display-name";
export { buildQrPayload, verifyQrScan } from "./qr"; // buildQrPayload: MEDICAL CAMPS #1156 prints the patient QR on the camp card
export type { QrVerifyResult } from "./qr";
export { isValidUhid, registrationConfigured, PatientError } from "./uhid";
export type { PatientErrorCode } from "./uhid";
export * from "./events";
/**
 * ER lane 1 (#808) — the emergency department's `link_identity` FILES a merge request (unknown → true record) in its own
 * transaction, through the one writer of `patient_merge_requests`, and reads the request's stage back for the ER desk. The
 * merge itself, its approval and its execution stay here.
 */
export { MERGE_APPROVAL_TYPE, createMergeRequest, getMergeRequest } from "./merge";
