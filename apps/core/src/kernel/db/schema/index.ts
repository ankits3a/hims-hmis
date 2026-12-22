export * from "./events";
export * from "./eventCursors";
export * from "./eventIdempotency";
export * from "./auth";
export * from "./workflow";
export * from "./approvals";
export * from "./patients";
export * from "./tariff";
export * from "./opd";
export * from "./billing";
export * from "./worker";
export * from "./alerts";
export * from "./notifications";
export * from "./reach";
export * from "./retention";
export * from "./ops";
export * from "./search";
// The V/A/L/S/R/P daily counters — kernel-level because opd, lab, radiology and pharmacy all
// draw from them; see episodes.ts for why they are not `document_series`.
export * from "./episodes";
// PLAN 09 — the counterparty side first: `membership.ts` points at `counterparties`, never the
// reverse (DD1), and reading them in dependency order is the cheapest way to keep it that way.
export * from "./partners";
export * from "./membership";
// PLAN 16a — the formulary: brand → active moiety → drug class, and the moiety-level interaction
// pairs the OPD check suite reads. `modules/opd` reaches it only through read helpers (the
// `listAllergies` precedent), never by importing these tables.
export * from "./formulary";

// The ICD-10 tabular list — the diagnosis catalogue the consult screen completes from and MRD
// codes from. A pure reference table: nothing writes to it but the importer, and nothing foreign
// keys to it, so it sits under no other schema in the dependency order.
export * from "./clinical-coding";
// The desk's photograph of a paper slip. The row is metadata and a storage key; the BYTES live
// behind `kernel/documents` — a disk adapter now, an object store when the owner adds one.
export * from "./documents";
// PLAN 13 T1 — the resource registry, LAST because of dependency order. `opd.ts` above declares
// BOTH its `room_id` foreign keys into `resources.id` (T6 repointed them; T7's `0033` dropped
// `opd_rooms` entirely), so `opd.ts` depends on THIS file and not the other way round, and the
// registry must be readable before the module tables that point into it.
export * from "./resources";
// PLAN 14 T1 — materials, LAST because it is the only file that depends on TWO of the files above:
// `items.formulary_medicine_id` references `formulary_medicines` (DD3) and six of its tables
// reference `resources` (every stock location is a registry resource of kind `store`, DD2). It is
// therefore downstream of both `formulary` and `resources` and neither is downstream of it.
export * from "./materials";
// PLAN 15 T1 — the mini-OT, LAST because it is downstream of both `patients` (every clinical
// document carries a real patient FK, billing's owner ruling R5) and `resources` (the theatre and
// the two recovery bays ARE registry rows, DD3). Nothing above depends on it: materials learns
// about a day-care case only through the `consignment.deployed` event payload, never by import.
export * from "./ot";
// PLAN 07a T2 — the PHI access log. It references NOTHING: `actor_id` and `patient_id` are plain
// text on purpose (its own header carries the reasoning), so it sits downstream of no table and
// nothing is downstream of it. That independence is the point — an audit log must outlive the
// record it describes, and an FK would couple it to that record's truncate group and lifecycle.
export * from "./phi-access";
// PLAN 07c T8 — the desk's per-user daily rollup. Like `phi-access` it references NOTHING: it is a
// CACHE derived from the primary tables, so an FK would couple a rebuildable projection to the
// lifecycle of the rows it summarises and would put it in their truncate group for no benefit.
export * from "./desk";
// PLAN 17 PHASE 0 T1 — the P2 order envelope, LAST because it is downstream of both `patients`
// (every clinical document carries a real patient FK, billing's owner ruling R5) and `tariff`
// (`order_items.service_id` references `services.id`, the only tariff link the envelope has, DD10).
// Nothing above depends on it: a module that claims an order kind hangs its OWN tables off
// `order_item_id` and never adds a column here.
export * from "./orders";
// PLAN 17 T1 — the central lab, LAST because it is downstream of FOUR of the files above:
// `lab_orderables.service_id` → `tariff.services`, `lab_specimens.patient_id` → `patients`,
// `lab_items` / `lab_results` / `lab_sla_breaches` → `orders.order_items`, and
// `lab_items.invoice_id` / `invoice_line_id` → `billing.invoices` / `invoice_lines` (DD6 — the lab
// posts its own money and the envelope holds none). Nothing above depends on it: these thirteen
// tables are the lab's EXTENSION of the order envelope, keyed `order_item_id`, and phase 0 §8.1
// forbids them adding a column to it.
export * from "./lab";
// PLAN 18a T1 — radiology & imaging, and the PCPNDT register. LAST, because between them they are
// downstream of SIX of the files above: `imaging_studies` references `patients`, `orders` /
// `order_items` (it is an EXTENSION of the envelope, keyed `order_item_id`, phase 0 §8.1),
// `tariff.services`, `resources` (a modality is a `device` registry row, DD6) and
// `billing.invoice_lines` (DD12 — the study LINKS to a line the counter raised and composes no
// invoice of its own). `pcpndt.ts` reads `resources`, `patients` and `auth.users`.
//
// `pcpndt` is exported BESIDE radiology rather than inside it because it is its own MANIFEST (DD1):
// 15b and 62 install the statutory register without installing radiology, and
// `pcpndt_form_f.study_id` is deliberately plain text for exactly that reason (§6.5).
export * from "./radiology";
export * from "./pcpndt";
// PLAN 16c T1 — the OPD dispense counter. `pharmacy.ts` REFERENCES `items`, `stock_batches`,
// `stock_ledger` and `stock_reservations` and writes none of them (Plan 14 §4A.2: one ledger, in
// materials); it references `orders`/`order_items` (the `medication` kind's envelope), `opd_prescriptions`
// (what is dispensed), `invoices`/`invoice_lines` (what it was billed as) and `services` (the bridge).
export * from "./pharmacy";
// PLAN 18c T1 — the AERB registers. `aerb.ts` reads `resources` (the licensed machine) and
// `auth.users` (the appointed RSO/physicist) and NOTHING of radiology's: it is its own MANIFEST for
// the reason `pcpndt` is (D1), so the cath lab (63) and radiation oncology (64) file a licence and
// write a dose row without installing a department. Radiology is its first CONSUMER, not its owner.
export * from "./aerb";
// FD-24 T1 — the print outbox. `printing.ts` references `patients` (what a job is about) and
// `auth.users` (who asked). It knows nothing of opd or billing: the counter, the vitals bay and the
// cashier all enqueue through the same kernel, for the reason `notify` is a kernel and not a module.
export * from "./printing";
// PHASE R (R1) — the hospital's ORGANISATIONAL departments, beside `opd_departments` and never
// instead of them (stress test S3): the intern year posts to Community Medicine, Anaesthesia,
// Casualty and Forensic Medicine, and none of those four is a place a patient is given a token for.
export * from "./org";
// PHASE R (R1) — the roster's own vocabulary of DUTY. `roster.ts` reads `auth.roles` and nothing of
// any department's: it is its own MANIFEST for the reason `aerb` is (D1) — the duty manager, the
// on-call radiologist, the lab's critical ladder, every ward and every clinical unit owe it rows.
export * from "./roster";
export * from "./abdm"; // ABDM S0 — the message log
// STAFF ATTENDANCE (owner 2026-10-09) — the copy of the attendance system's data. Reads `auth.users`
// (the one link, `att_staff.user_id`) and nothing else; nothing reads it but `modules/attendance`.
export * from "./attendance";
// THE OUTSIDE-TEST CATALOGUE (owner 2026-10-10, decision 0067) — ECG, echo and the like, advised by the
// doctor and done outside until the hospital has the facility. References `services` only.
export * from "./ordering";
// E0.1 — the copilot ledger (decision 0064): asks, acts and the staff notice. References nothing
// (plain-text actor ids, the `phi-access` reasoning), so it sits downstream of no table.
export * from "./copilot";
// E1.2 — personal reminders (decision 0064): a person's own reminders, raised on their own bell and phone.
export * from "./reminders";
export * from "./doctor-desk"; // DOCTOR DESK DD-0 (#626) — briefs, nudges, agent runs, reads; references auth.users only
// STORES S1 (#1111, decision 0099) — the non-drug Stores module's "Not in the list" requests. Downstream
// of `materials` (`items`) and `resources` (the shelf), and nothing above reads it.
export * from "./stores";
// E1.1 (#718) — IPD bed reservations and blocks. References `resources` (the bed) and nothing of any module's.
export * from "./ipd";
// E0.1 TASK ENGINE (issue #713, decision 0072) — service work at a place and its append-only history.
// References `resources` (the place) and `patients` (optional); nothing reads it but `modules/tasks`.
export * from "./tasks";
// E4.2 (#734) — rounds, inpatient orders, cross-consults. References `ipd_admissions` and `patients`.
export * from "./ipd-rounds";
// E4.3 (#735) — the eMAR: verify, issue, labels, doses, acts, infusions, narcotic register. References `ipd_orders`.
export * from "./ipd-emar";
// E5.3 (#740), E5.4 (#741) — copilot drafts of an admission (since yesterday, SBAR, discharge). References `ipd_admissions`.
export * from "./ipd-copilot";
// #604 (decision 0075) — the TPA desk: insurer queries, documents, scheme packages, claim events and deductions.
// References `ipd_admissions` and `ipd_payer_claims`.
export * from "./ipd-tpa";
// WM-1 (#982, decision 0089) — the ward's nurses: shift maps, their staff, bed-to-nurse assignments, acuity, ratio
// breaches. References `resources` (ward, bed), `ipd_admissions` and `patients`.
export * from "./ipd-ward";
// WM-2 (#983, decisions 0089 / 0091) — ward safety, stock and quality: risk scores, care plans, restraints, lines, crash
// carts, narcotic keys, ward stores and par, ward-stock uses, safety events. References `resources`, `ipd_admissions`, `patients`.
export * from "./ipd-ward-safety";
// E1.7 BIO-MEDICAL WASTE (issue #724, decision 0072) — bags, manifests, disputes and the bags' append-only history.
// References `resources` (the place a bag is generated at); nothing reads it but `modules/bmw`.
export * from "./bmw";
// E2.4 LINEN (issue #728, decision 0072) — the linen catalogue, par levels, the append-only movement ledger, laundry
// batches and their short deliveries, condemn requests and ward counts. References `resources` (wards); nothing reads
// it but `modules/linen`.
export * from "./linen";
// E1.5 MAINTENANCE (issue #722, decision 0072) — repair tickets and their append-only history. References
// `resources` (the place), `ipd_bed_blocks` (the bed's block) and `tasks` (the repair task).
export * from "./maintenance";
// HK-1 HOUSEKEEPING (issue #973, decision 0086) — areas and their door QR, checklists, contractors and staff, the shift
// rota, rounds, work proof and door requests. References `resources`, `tasks` and `users`; nothing reads it but
// `modules/housekeeping`.
export * from "./housekeeping";
// E1.3 (#720) — attendant and visitor passes. References `ipd_admissions` and `resources` (the ward).
export * from "./passes";
// E1.6 TRANSPORT (issue #723, decision 0072) — a transport task's extra facts (mode, oxygen, escort, handover).
// References `tasks`, `ipd_admissions` and `resources`; nothing reads it but `modules/transport`.
export * from "./transport";
// E4.4 DIET (#736, decision 0072) — meal rounds, diet orders, NPO, the meal lists and their trays, dietician consults.
// References `ipd_admissions` and `resources` (the ward); nothing reads it but `modules/diet`.
export * from "./diet";
// ER lane 1 (#808, decision 0076) — the emergency department: the ER episode, the pre-alert and the ER band register.
// References `patients`; nothing reads it but `modules/emergency`.
export * from "./emergency";
// ICU IC-1 (#984, decision 0090) — ICU requests, device links, the gateway feed (numbers partitioned daily, 72 h), the
// hourly chart, alarms and limits, bundles, visits and the family's daily update. Nothing reads it but `modules/icu`.
export * from "./icu";
// CN-1 CANTEEN (issue #977, decision 0088) — outlets, tills and sessions, the menu and price lists, staff meal rules and
// cards, bed QRs, sales and their lines, charity grants and caterer rent invoices. Nothing reads or writes them but
// `modules/canteen`.
export * from "./canteen";
// MEDICAL CAMPS (#1156, decision 0103) — camps, their team and doctors, registrations, screenings and the
// camp doctor's note. Downstream of `patients` and `opd` (`opd_doctors`); nothing above reads it.
export * from "./camps";
// HR-0 (#1178) — one staff record per person, dated job rows, joining and exit checklists. References
// `auth.users` (the optional login) and `org_departments`; read and written only by `modules/hr`.
export * from "./hr";
// HR-1 (#1179) — privileges and the credential reminders already sent. References `hr_staff`, `auth.users`
// and roster's `staff_credentials`; read and written only by `modules/hr`.
export * from "./hr-credentials";
// HR-2 (#1180) — leave rules (dated) and the leave ledger. References `hr_staff` and roster's `staff_absences`;
// read and written only by `modules/hr`.
export * from "./hr-leave";
// HR-3 (#1181) — the mandatory training register: courses, sessions and one record per person trained.
// References `hr_staff`; read and written only by `modules/hr`.
export * from "./hr-training";
// HR-4 (#1182) — correction requests a person files about their own details. References `hr_staff`;
// read and written only by `modules/hr`.
export * from "./hr-requests";
// HR-5 (#1183) — the HR letter register (numbered letters with their printed snapshot). References
// `hr_staff`; read and written only by `modules/hr`.
export * from "./hr-letters";
// HR-6 (#1184) — confidential case files (grievance, POSH, discipline), their step log and the audit of reads.
// References `hr_staff`; read and written only by `modules/hr`, behind each kind's own permission.
export * from "./hr-relations";
// HR-7 (#1185) — the occupational health register (hepatitis B, exposures with PEP, health checks).
// References `hr_staff`; read and written only by `modules/hr`, under `hr.occhealth.manage`.
export * from "./hr-occhealth";
// HR-9 (#1236) — overtime requests and their one decision. References `hr_staff` and `org_departments`;
// read and written only by `modules/hr`. Comp off lives in the leave ledger (`hr-leave`).
export * from "./hr-overtime";
