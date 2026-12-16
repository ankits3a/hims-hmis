---
type: module-notes
title: "camps — module notes"
description: "Why and traps of the medical camps module: register, screen and treat at a village camp, then a free-consult pass that OPD honours as a free revisit."
resource: apps/core/src/modules/camps
tags: [camps, opd, patients, outreach]
generated: { by: agent:claude, at: 2026-12-07 }
verified: []
stale_after: 2027-03-07
---
# camps — module notes

Hand-written notes: the WHY and the traps. Signatures, routes and tables are generated in
`docs/architecture/modules/camps.md`. Paths are relative to `apps/core/src/modules/camps/` unless they start with a
module name, `kernel/` or `apps/`. Owner rulings: `docs/decisions/0103` (camps v1). Spec: `docs/specs/1156-medical-camps.md`.

## 1. Purpose
Free village camps, two a month (owner 2026-12-07). Staff register, screen and treat at the camp on phones and a laptop;
every patient leaves with a printed card carrying a booked hospital slot and a camp pass (one free OPD consult, 15 days).

## 2. Where things live
- The camp, its team and doctors, registrations, screenings and the doctor's note: `kernel/db/schema/camps.ts`.
- The PASS is OPD's (`opd_visit_passes`, `opd/visit-pass.ts`), because OPD owns the free visit it grants, the way it owns
  the referral window. `pass.ts` issues it through opd's index; nothing here writes an OPD table.
- The card (`card.ts`) is HTML the web opens and prints through the browser dialog (thermal 72 mm or A4). Its QR is the
  patient's own signed QR (`patients.buildQrPayload`), so the desk scanner already finds the patient.

## 3. Rules and traps
- **Same person = same phone (last ten digits) AND same name** ignoring case and spacing (`registration.ts`
  `findSamePerson`). A household shares one phone, so phone alone is never the person.
- **Consent is per registration** and the schema's check ties `consent_at`/`consent_by` to "any channel on". The kernel
  STOP (`patient_message_preferences`) still silences everything.
- **"Used" is derived.** A pass is used while a non-abandoned visit names it (`opd_encounters.visit_pass_id`, partial
  unique index). Abandoning the visit gives the pass back. Only `appointment_id` on a pass is ever set later.
- **A pass visit is a free `revisit`** (`opd/encounters.ts` `openVisitCore`), and billing never charges a visit that names
  a pass even if a revisit fee is priced (`billing/charge-rules.ts` `feeServiceFor`). Tele-calls and lab/imaging walk-ins
  never spend a pass.
- **`vitals_desk` holds no camps permission**: `camps.register` creates patients, and registration is the desk's work
  (`test/seed-roles.test.ts`). Camp vitals staff work under the front-desk role.
- Risk thresholds are in `screening.ts` (`riskFlags`); a high-risk flag puts the patient on the 2-hour call list.

## 4. Part 2 (D5, D7, D9, D10)
- **Stock** (`stock.ts`): one materials store per camp (`camps.stock_store_id`). Issue → receive by ANOTHER person →
  `consume` per patient (`camp_dispenses`, batch + pharmacist + landed cost) → return → receive back. Reconciliation
  reads the camp store's ledger (receive +, consume −, issue −). Never bypass `transfer_self_receipt`.
- **Messages** (`messages.ts`): queued on the pass and on a rebook, `ref_type = 'camp_registration'`; the opd
  visit-opened hook (registered on import) expires them; a STOP (webhook or call) marks
  `camp_registrations.messages_stopped_at` and nothing is queued again. The kernel STOP is not written by the webhook.
- **Calls** (`call-list.ts`): computed when read; `camp_calls` is append-only; reasons and timings in the file header.
- **Report** (`report.ts`): counts, revenue windows, medicine cost from `camp_dispenses`, manual `camp_costs`.

## 5. Not yet
SMS STOP (needs an inbound number), IVR, family card, transport, the test discount at the lab bill.
