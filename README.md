# HMIS

Agentic hospital operating system. Specs: `docs/superpowers/specs/`.

## Run locally
1. `docker compose -f docker/docker-compose.dev.yml up -d`
2. `pnpm install && pnpm --filter @hmis/core db:migrate`
3. `pnpm --filter @hmis/core start:dev` → http://localhost:3000/health
   (known issue since Plan 07, §2.58: this crashes at `OpdRealtimeRegistrar.onModuleInit` because
   `tsx`'s esbuild transform emits no `design:paramtypes` metadata for Nest's constructor
   injection. Production never hits it — see **Deployment (Plan 11a)**'s run-commands note below
   for the compiled command that does start clean.)

## Verify (what CI runs)
`pnpm verify`  — typecheck + lint + tests (needs the compose DB up)

## Auth bootstrap
1. Copy `apps/core/.env.example` → `apps/core/.env` and fill it (`openssl rand -hex 32` for `SECRET_KEY`); `chmod 600`.
2. `pnpm --filter @hmis/core db:migrate`
3. `pnpm --filter @hmis/core seed:admin` (reads `ADMIN_*` from the env)
4. Agents: `pnpm --filter @hmis/core agent:create` (reads `AGENT_NAME`; prints the API key once)

## Workflow engine
Definitions are versioned data (draft → approve per change class → activate; immutable once
active; one active version per key). Instances pin their definition version; transitions
enforce the definition's allowed roles. SLA timers are DB rows: `runDueTimers()` emits
`sla.breached` and climbs escalation ladders — it runs on a clock as of Plan 08.5 (the worker
process's scheduler; see **Worker process** below), same as `runDispatchCycle` and
`sweepExpiredTempRoles`. Authoring flows: POST /workflow/definitions with
`{ key, title, changeClass, initialState, states, transitions }` — every branch must reach
a terminal state or the draft is rejected with the full problem list.

## Approvals engine
One generic mechanism (spec §8): request → approver role → approve/reject with a mandatory
note → event. Every request type is registered configuration backed by a workflow definition
(`approval_<typeKey>`, built by `approvalFlowDefinition`, activated through the workflow
engine's own draft→activate governance), so closure SLAs and escalation ladders run on the
workflow engine's DB-row timers — `runDueTimers()` runs on the worker's clock as of Plan 08.5
(see **Worker process** below). Requester≠approver is enforced through the seeded `requester_approver` SoD
pair; decisions are single-winner instance transitions. C-12 cumulative same-patient/
same-payee/same-IST-day totals are snapshotted on every money request (report-only —
thresholds arrive with CA configuration in Plans 06/08). Urgency classes
routine|urgent|emergency are fixed per type; act-first-review-after needs the type's
opt-in plus a justification note. Routes: POST /approvals/types · POST /approvals ·
GET /approvals (role-scoped worklist) · GET /approvals/:id · POST /approvals/:id/approve ·
POST /approvals/:id/reject.

## Patients module (Plan 05)

The first domain module: `apps/core/src/modules/patients/` owns the patient master (spec §6).
Other modules reference `patient_id` and import ONLY from `modules/patients/index` (or consume
events) — the module-isolation lint rule enforces it. UHID = `<PREFIX>-<8 digits>-<Verhoeff>`;
phone-first search carries a CI-enforced <300 ms budget (`test/perf-patient-search.test.ts`).
Merge/unmerge are approval-gated through the approvals engine (types `patient_merge`,
`patient_unmerge` — act-first enabled; `executeMerge` itself stays check-on-execute BY DESIGN,
never an event consumer — a merge is a synchronous admin action a human is waiting on at the
screen, and the worker existing does not change that). Guardian majority is read-time-enforced;
`sweepGuardianMajority` is one of the worker's scheduled sweeps as of Plan 08.5 (daily 00:05
IST — see **Worker process** below), alongside `runDispatchCycle`, `sweepExpiredTempRoles`,
`runDueTimers`, `sweepAppointmentNoShows` and `runDailyClose`.

### Go-live runbook (owner steps, once per environment)
1. Choose the UHID prefix (Class A decision — printed on every card):
   `UHID_PREFIX=<PREFIX> pnpm --filter @hmis/core seed:registration` — production runs `U`
   (owner ruling 2026-08-25), giving UHIDs of the form `U12345013`: the prefix, a 7-digit serial
   and a Verhoeff check digit, nine characters with no separators. See **UHID format** below.
2. Register the merge approval types as data (no code): build each definition with
   `approvalFlowDefinition({ typeKey: "patient_merge" | "patient_unmerge", approverRole: <role>, ... })`,
   draft + activate through `/workflow/definitions` (drafter ≠ activator), then `POST /approvals/types`
   (`patient_unmerge` with `urgencyClass: "urgent", actFirstAllowed: true`).
3. Grant `patients.*` permissions to the registration-desk role; `patients.confidential.read`
   and `patients.merge` only to the roles the owner designates.

### UHID format (owner ruling 2026-08-25 — replaces `<PREFIX>-<8 digits>-<check>`)
`<PREFIX><7-digit serial><Verhoeff check digit>` — production: `U12345013`. Nine characters, no
separators, because a UHID is typed into a search box far more often than it is read off a card.
The check digit is Verhoeff (Aadhaar's algorithm, Plan 05 Q6, retained): it rejects every
single-digit typo and every adjacent transposition before one can land a desk on a stranger's chart.

**Serials 1–1,234,500 are reserved and carry NO meaning.** The floor exists so the first card reads
`U12345013` rather than `U00000017`, and so a memorable number can be minted by hand one day. It is
deliberately **not** a VIP or membership band: a UHID is printed, spoken across a counter and texted,
so a semantic range would broadcast exactly what `patients.is_confidential` (§14) exists to seal —
and status is revocable while a UHID is not. VIP is `is_confidential`; membership is Plan 09's
instrument record. `allocateUhid` refuses any serial inside the band, so a counter reset below the
floor halts registration loudly instead of quietly issuing a reserved number.

Search accepts `U12345013`, `u12345013`, bare `12345013`, the leading serial without the check digit,
any trailing run of 4+ digits, and any of those with stray spaces or hyphens.

**Re-minting old-format patients** (commissioning only — this renumbers people, which is normally
the one thing a UHID exists to prevent). **Re-seed the prefix FIRST**: the script mints through
`allocateUhid`, which reads `registration_config`, so running it before step 1 above would stamp
every patient with the OLD prefix and leave nothing for a second run to fix (it is idempotent on
format, not on prefix). Order: `UHID_PREFIX=U … seed:registration`, then
`DRY_RUN=1 pnpm --filter @hmis/core remint:uhids` to see the census, then the same command without
`DRY_RUN` to write. Old ids are parked in `legacy_uhid` and
`qr_version` is bumped so every card printed under the old format fails verification rather than
resolving to a number its patient no longer has.

## Episode numbers — V/A/L/S/R/P (owner ruling 2026-08-25)
`<letter><YYMMDD><4-digit daily serial>`, eleven characters, no separators. The counter resets each
day and is keyed on the **service date**, never the insert instant.

| Letter | Document | Allocated today? |
|---|---|---|
| `V` | Visit / encounter — `V2608250147` | yes, at `openVisit` |
| `A` | Appointment — `A2608250042` | yes, at booking and at reschedule |
| `L` | Lab order | reserved — lab module not built |
| `S` | Lab specimen / accession | reserved |
| `R` | Radiology order | reserved |
| `P` | Pharmacy dispense | reserved |

**This is deliberately not the UHID's design and not the invoice's.** A UHID names a person and is
typed constantly, so it spends nothing on self-description. An episode number names an event and is
mostly printed, scanned and stuck to a tube or a film jacket, so it carries its own date. An invoice
number is `INV/2627/000123` because GST demands a per-fiscal-year consecutive serial — tax law, not
usability — which is why `episode_series` is a **separate table** from `document_series`: the two
counters answer to different authorities and nobody tidying a clinical counter should be one typo
from resetting a statutory one. Gaplessness is required of the GST series and **not** of this one.

**One encounter = one visit number, including same-day re-entry.** A patient sent back through the
queue after results is on the same visit; the token is reused and so is the `V` number. Minting a
second there would attach results to a visit that never ordered them.

`L`/`S` are two numbers because an *order* ("CBC + LFT") and a *specimen* (the tube) are different
objects — one order yields several tubes — and a single number cannot express a haemolysed sample
being redrawn without cancelling the order. A lab or radiology order must also be able to exist
**without** a parent visit: direct walk-in tests and camp screenings are real, and a number that
requires a visit forces staff to fake one.

**The date reads YYMMDD, which is ambiguous to an Indian desk** — `260825` is 25-Aug-2026 here and
26-Aug-2025 under DD-MM-YY. YYMMDD is kept because it makes the id sort chronologically; the
mitigation is that every artifact prints a human date beside it. The token slip binds them on one
line (`V2608170001 · 17-Aug-2026`); the e-Rx already carries a four-digit-year date of its own.

## Web app (Plan 05)

`apps/web` — React 19 + Vite 7 SPA (Tailwind 4, shadcn/ui, TanStack Router/Query, RHF+zod,
i18next hi/en, Vitest). Rides root `pnpm verify` (typecheck via `pnpm -r exec tsc --noEmit`,
tests via `pnpm -r test`, lint via root `eslint .`) — CI needed NO change. Dev:
`pnpm --filter @hmis/web dev` (proxies /auth,/patients,/approvals,/workflow to :3000).
Build: `pnpm --filter @hmis/web build` → `apps/web/dist` (served by Caddy in Plan 11).
Screens: registration desk (search-first, C-18 photo confirm, printed QR card), patient
detail, merge review (approval-gated), approvals inbox (generic — serves every engine type).
Keyboard: `/` search · F2 new patient · Alt+M merge · Alt+A approvals · Enter advances ·
Alt+S submits. UI language ≠ patient message language (the latter is a patient field).

## Tariff module (Plan 06)

The second domain module: `apps/core/src/modules/tariff/` owns the service master, versioned
tariffs with the tariff-lock rule, the best-single-benefit adjustment contest, GST computation
with the exemption-boundary logic, and the tariff-revision workflow (spec §7, C-3, D-3, D-8,
§11.11). Other modules import ONLY from `modules/tariff/index` (or consume the
`tariff.revision_applied` / `config.validated` events) — the module-isolation lint rule enforces
it, and `test/tariff-lifecycle.e2e.test.ts` is the executable proof: it drives a full
draft → submit → approve → activate → reprice cycle importing every tariff symbol from the
index alone, never an internal file.

`priceInvoiceLines` and `simulateRevision` are PURE and SYNCHRONOUS: `money.ts`, `types.ts`,
`contest.ts`, `gst.ts`, `pricing.ts`, `simulation.ts` contain no `await`, no import from any
`kernel/` path, no `new Date(`, no `Math.random` — CI greps those exact strings against those
exact files. Everything impure (resolving the active tariff version, loading
services/GST/rules/regulated-prices from the database) lives in `context.ts`'s
`loadPricingContext`, so the golden suite (`golden/fixtures/*.json` + `golden.test.ts`) stays
hermetic — no database, no clock, no randomness — and every fixture's `workings` field is
hand-derived from the spec, never produced by running the engine (the §3.14 defense against an
assertion that passes for the wrong reason). Plan 08 (billing counter) imports
`priceInvoiceLines` + `loadPricingContext` from this index and issues immutable invoices from
`PricedLine[]`; Plan 09 (memberships/coupons) registers two more `AdjustmentSource`s against the
`AdjustmentSource` interface fixed here and adds its own fixtures to THIS harness (same fixture
schema, same `golden.test.ts` count-bump protocol).

### Go-live runbook (owner steps, once per environment)
1. ~~Register the `tariff_revision` approval type as data (no code): build the definition with
   `approvalFlowDefinition({ typeKey: "tariff_revision", approverRole: "owner", ... })`, draft +
   activate through `/workflow/definitions` (drafter ≠ activator), then `POST /approvals/types`.~~
   **DONE BY `seed:tariff` SINCE PLAN 11g — this is no longer an owner step.** Nothing registered
   this type until 2026-08-25, which is why `submitVersion` threw `unknown_type` on the live box
   and the synthetic smoke test had to register it by hand (report D7, gap 2);
   `registerTariffApprovalTypes` now does it, idempotently, on every deploy. **The struck text
   stays as the record of what the step used to be, and because it still describes the SHAPE of
   the registration.** The §10.4 Class-A two-key upgrade (owner + Medical Superintendent) is a
   workflow-definition **data** change at that point, not a code change — v1 registers a single
   approver role because the shipped flow builder supports exactly one.
   **Still open and still an owner ruling: no role holds any `tariff.*` permission** (report D7,
   gap 1), so the tariff cannot yet be operated through any screen.
2. `pnpm --filter @hmis/core seed:tariff` (dev-placeholder GST categories/settings/D-8 caps),
   then load the hospital's real tariffs and regulated prices through the `/tariff/services` and
   `/tariff/versions` API.
3. CA sign-off (§19): review every `gst_config`/`gst_settings` row against real practice —
   including **G13's assumption that the room-rent ₹5,000/day threshold compares the
   post-discount charged value**, not the pre-discount tariff — then set `caSigned: true` via
   `PUT /tariff/gst/settings`.
4. `pnpm --filter @hmis/core validate:tariff` must print `ok=true` before the first live invoice
   (D-17) — the golden suite plus this script's printed report is the config-validation
   evidence.

## OPD module (Plan 07)

The third domain module: `apps/core/src/modules/opd/` owns the OPD spine — twelve tables
(`opd_config`, `opd_departments`, `opd_rooms`, `opd_doctors`, `opd_doctor_schedules`,
`opd_doctor_leaves`, `opd_appointments`, `opd_queue_sessions`, `opd_encounters`,
`opd_queue_entries`, `opd_vitals`, `opd_prescriptions`, migration `0010`). Other modules import
ONLY from `modules/opd/index` (or consume its events); the module itself reads no patient table —
demographics, allergies and merge chains come from `modules/patients/index`.

**Encounter lifecycle = workflow DATA.** The `opd_visit` definition (Class A, served verbatim by
`GET /opd/definition`) runs on Plan 03's engine: `registered` (SLA 20 min) → `waiting` (45 min,
`alerting: "active"`, escalation front_office_supervisor@15 / duty_manager@30) → `in_consultation`
(60 min) → `completed`, plus `awaiting_results` (240 min) for the same-day return with results and
the terminal `abandoned`. Transition roles: `registered→waiting` [vitals_desk, nurse, doctor] ·
`waiting→in_consultation` [doctor] · `in_consultation→completed|awaiting_results` [doctor] ·
`awaiting_results→waiting` [front_office, vitals_desk, nurse, doctor] ·
`{registered,waiting,awaiting_results}→abandoned` [front_office, front_office_supervisor].
`opd_encounters.status` MIRRORS the instance and is written by exactly one function
(`moveEncounter`) in the same transaction as the engine's single-winner transition; the engine's
`stale_transition` / `instance_not_active` / `unknown_transition` all surface as ONE OPD code,
`encounter_state_conflict`.

**Visit type** is auto-detected at visit open: the anchor is the patient's most recent COMPLETED
encounter in the SAME department (across the merge chain). None ⇒ `new`; else `revisit` when the
inclusive IST day gap is ≤ that encounter's own `follow_up_days` (config default 7; a doctor may
set 15/21/30 at completion, capped per doctor per IST month), else `renewal`. Plan 08 branches its
fee on `visit_type` (revisit free).

**Tokens and queue.** One `opd_queue_sessions` row per doctor per IST day carries the token counter
(`UPDATE … SET next_token = next_token + 1 RETURNING`) and the call counter. Priority classes:
**0** danger vitals · **1** same-day re-entry · **2** DUE appointments (late never expires) ·
**3** walk-ins FIFO · **4** FUTURE appointments — so a walk-in beats a future appointment, never a
due one. Within 0/1/3 by `eligible_at` then the bigserial `seq` (arrival order — never the ULID id);
within 2/4 by `appointment_at` then `seq`. A skip re-queues with `eligible_at = now` (the patient
loses their place, never their token) and becomes `left` after `max_skips_before_left`. A re-entry
reuses the token. The E-32 perk hook (`perk_every_nth`) is shipped but OFF (null in the seed): Plan
09 sets it, and it can never overtake classes 0–2. Public surfaces (display board) carry token,
room and doctor only — never patient identity.

**Vitals** are age-banded (`infant` <1 · `child_1_5` <6 · `child_6_12` <13 · `adult`; unknown DOB ⇒
adult) with per-band required fields and inclusive danger bounds, all config data in
`opd_config.danger_ranges` (India-standard first values — clinical staff revise at UAT). Weight is
required under 18 (§11.8). A breach mints `vitals.danger_flagged`, flags the encounter and its
waiting queue entry (class 0), and NEVER auto-clears in Plan 07 — a later normal reading leaves the
flag, so the doctor sees the history.

**e-Rx.** Prescriptions are versioned per encounter (a re-issue supersedes; exactly one `active`
row). Every line is matched case-insensitively, in both directions, against the patient's ACTIVE
allergies: a match without a per-line reasoned override is `allergy_conflict` (409, matches in
`detail`). The stored document is a FHIR-shaped Bundle. The printed QR payload is
`rx1.<prescriptionId>.<encounterId>.<version>.<sig>`, HMAC-signed under `SECRET_KEY`;
`POST /opd/prescriptions/verify` always answers HTTP 200 — `{ ok: true, … }` or `{ ok: false,
reason: "malformed" | "invalid_signature" | "stale_version" | "unknown_prescription" }` — and every
failure appends `qr.signature_failed`. There is deliberately no signature line on the print (owner
decision: the signed QR is the authentication).

**Error body.** OPD refusals return an OBJECT: `{ statusCode, message, code, detail? }` — six
screens and the pharmacy scanner branch on `code`, and the allergy warning has to carry its matches.
This is deliberately WIDER than the patients/tariff modules' `code: message` string bodies; neither
side is realigned.

**Events** (all `module: "opd"`): `appointment.booked` · `appointment.rescheduled` ·
`appointment.cancelled` · `appointment.no_show` · `doctor_leave.scheduled` · `doctor.secondary_department_set` ·
`doctor.secondary_department_ended` · `visit.opened` ·
`patient.checked_in` · `visit.transferred` · `visit.abandoned` · `vitals.recorded` ·
`vitals.danger_flagged` · `queue.called` · `queue.skipped` · `consultation.started` ·
`consultation.completed` · `prescription.issued` · `referral.issued` · `admission.requested`, plus
`qr.signature_failed` for e-Rx scans.

**Sweeps.** `sweepAppointmentNoShows` is one of the worker's scheduled sweeps as of Plan 08.5
(daily 23:55 IST — see **Worker process** below), alongside `runDispatchCycle`,
`sweepExpiredTempRoles`, `runDueTimers`, `sweepGuardianMajority` and `runDailyClose`.

**Perf budgets** are CI-enforced in `test/perf-opd-queue.test.ts` (300 doctor-days × 60 entries,
200k completed historical encounters): `listQueue` < 100 ms, `openVisit` including the visit-type
anchor < 100 ms, `boardSnapshot` over 300 sessions < 500 ms, and `EXPLAIN (FORMAT JSON)` proves no
`Seq Scan` on `opd_queue_entries` or `opd_encounters`.

**Permissions (15) and the recommended grants.** Route access is permission-gated; the encounter's
STATE MOVES are additionally gated by the workflow definition's role keys (`front_office`,
`front_office_supervisor`, `vitals_desk`, `nurse`, `doctor`), so a desk user needs both the
permission and the role.

| Permission | front_office | front_office_supervisor | vitals_desk | doctor | opd_admin | display | pharmacy |
|---|---|---|---|---|---|---|---|
| `opd.masters.read` | ✓ | ✓ | | ✓ | ✓ | | |
| `opd.masters.manage` | | | | | ✓ | | |
| `opd.config.manage` | | | | | ✓ | | |
| `opd.counter.flow.manage` | | ✓ | | | ✓ | | |
| `opd.appointments.read` | ✓ | ✓ | | ✓ | ✓ | | |
| `opd.appointments.manage` | ✓ | ✓ | | | | | |
| `opd.visits.read` | ✓ | ✓ | ✓ | ✓ | | | |
| `opd.visits.open` | ✓ | ✓ | | | | | |
| `opd.vitals.record` | | | ✓ | ✓ | | | |
| `opd.vitals.history.read` | | | ✓ | ✓ | | | |
| `opd.queue.read` | ✓ | ✓ | ✓ | ✓ | | | |
| `opd.queue.operate` | | | | ✓ | | | |
| `opd.queue.transfer` | | ✓ | | | | | |
| `opd.consult` | | | | ✓ | | | |
| `opd.prescriptions.verify` | | | | | | | ✓ |
| `opd.display.read` | | | | | | ✓ | |

Plan 05's `patients.register` / `patients.read` (and `patients.update` for quick allergies) stay
with the desk and vitals roles — the OPD screens read demographics through the patients module.

Owner ruling of 2026-08-23 assigns the four `workflow.definitions.*` strings, which appear in no
table above: `opd_admin` DRAFTS (`workflow.definitions.draft`), an `owner`-role user and a
`medical_superintendent`-role user each APPROVE (`workflow.definitions.approve`), and the `owner`
role ACTIVATES (`workflow.definitions.activate`); all three roles may `workflow.definitions.read`.
Drafter and activator are therefore different people, which is what the `workflow_drafter_activator`
SoD pair requires. The four `workflow.instances.*` strings stay deliberately ungranted: the OPD
flow calls `startInstance` and `transition` in-process from `modules/opd/encounters.ts`, never
through that controller, so granting them would mint authority nobody needs.

Owner ruling of 2026-08-26 moves three `auth.*` strings off `admin`, which appear in no table
above: the `medical_superintendent` role gains `auth.break_glass.review` and
`auth.elevation.review` — reviewing exceptional access is medical-record governance, not a
technical-administrator chore — and the `duty_manager` role gains `auth.temp_role.grant`, the
mechanism the night-shift bundling matrix was built on. `admin` keeps all three; these are
additions, not moves, and nothing is taken from the account that repairs the deployment. A fourth
string, `auth.break_glass.use`, is deliberately NOT granted to any clinical role: no route in the
tree sets `breakGlassBypass`, so an active break-glass grant currently unlocks nothing, and
granting the key to a door that opens on nothing would manufacture the appearance of an emergency
path. That one needs wiring and an owner ruling on whether a bypass may cross the confidential
gate, not a role row.

Owner ruling of 2026-09-28 gives `auth.break_glass.use` to the `medical_superintendent` role and to
no other role in the model. It now opens exactly one door: merging a sealed (confidential) patient
record refuses until the Medical Superintendent who approved the merge records a break-glass on
that record. It still opens no screen — no route sets `breakGlassBypass` — and no clinical or ER
role holds it; whether ER staff may open any record stays an open owner question. Every use lands
in the break-glass review queue the same role already reviews.

Owner ruling of 2026-08-26 assigns ten pairs that appear in no table above, closing permissions
that had no holder at all and therefore answered 403 to every account on the deployment. A new
`tariff_editor` role reads the price list, manages services and DRAFTS a version; the `owner` role
gains `tariff.read`, `tariff.versions.activate` and `tariff.config.manage`, so the person who
writes a price is never the person who publishes it, and `tariff_revision` still routes the
submission through `billing_manager` in between. `owner` also gains `approvals.types.manage` —
editing an approval type changes who may approve what, for every module at once. A new
`membership_admin` role gains `membership.import.run` and `membership.reconcile.operate` (the
holder-book import and the queue that never auto-links); `membership.catalog.manage` is
deliberately excluded because it guards no route anywhere in the tree. A new `biomedical_engineer`
role gains `ops.interface.manage` as a SECOND holder — `duty_manager` keeps it, because the night
shift must be able to silence an interface without waking the engineer.

Owner ruling of 2026-08-26 opens the patient-merge lane, which had never worked: a new
`mrd_officer` role gains `patients.read`, `patients.update` and `patients.merge`, and the
`medical_superintendent` role — named as the `approverRole` on both new approval types — gains
`approvals.requests.read`, `approvals.requests.decide` and `patients.read`, without which an
approver cannot reach the worklist or open the two records they are deciding about. The permission
alone was never the blocker: `patient_merge` and `patient_unmerge` were named by `merge.ts` from
Plan 05 and registered by nothing, so `requestApproval` threw `unknown_type` for every account.
`pnpm --filter @hmis/core seed:patients` registers them and now runs on every deploy. One person
may hold both roles — `assertNotSodPair("requester_approver", …)` still refuses their own merge.

Owner ruling of 2026-08-26 widens three roles that could not do their own jobs, in pairs that
appear in no table above. The `doctor` role gains `patients.read` and `patients.update`: the
consultation screen fetches `GET /patients/:id` and `GET /patients/:id/allergies`, both gated on
`patients.read`, so until this ruling a doctor in consultation was refused the allergy register —
measured on the live deployment, where every active doctor returned no such permission.
`patients.update` comes with it because an allergy discovered during a consultation is the best
moment there is to record one. The `pharmacy` role gains `patients.read` for the same safety
reason at the dispensing counter, and read-only: the allergy register belongs to the clinicians
who examine the patient. The `owner` role gains `billing.reports.read`, `billing.invoice.read` and
`billing.session.read` — it could not open an invoice, a dues ledger or a daybook — and
deliberately does NOT gain `patients.read`, because the owner is an administrative principal and a
blanket clinical read is not minimum-necessary; an owner who is also a clinician holds a second
role, visibly, instead.

### Go-live runbook — OPD (owner steps, once per environment)
0. `UHID_PREFIX=<PREFIX> pnpm --filter @hmis/core seed:registration` — **the `registration_config`
   row.** Numbered ZERO because it belongs to Plan 05 rather than to OPD, and because the steps
   below are cited by number elsewhere in this repository; it is listed here anyway because
   **without it `POST /patients` answers 400 (`registration_config row 'main' is missing`) and no
   OPD visit can be opened for a patient who cannot be registered.** Omitting it from this list
   cost a live go-live run one round trip on 2026-08-23. `UHID_PREFIX` is 1–5 uppercase letters
   (production runs `U`),
   it prefixes every UHID the hospital ever issues, and it is an **owner-gated Class A decision** —
   the script refuses anything else and does not guess. Idempotent (it updates on conflict), so a
   prefix chosen in error can be corrected while few UHIDs exist; already-issued ones keep the old
   prefix.
1. `pnpm --filter @hmis/core seed:opd` — the `opd_config` row (slot length, follow-up defaults,
   danger ranges, letterhead, skip cap; perk hook off), the OPD role keys and the placeholder
   departments. Idempotent.
2. `pnpm --filter @hmis/core seed:roles` — the seed above CREATES role keys and grants NOTHING;
   this one writes the `role_permissions` rows for the table above, cell for cell, and creates
   `pharmacy` (which `seed:opd` does not carry) along with the billing section's `cashier` and
   `billing_manager`. Idempotent, and it follows the MANIFESTS rather than this table: a string no
   module manifest declares is refused outright, never granted quietly. `seed-roles.test.ts`
   parses this table and compares it against the seed both ways, so a transcription error here
   fails the build. Assigning each user their role(s) at hospital scope is still a separate step.
3. `cat roster.json | pnpm --filter @hmis/core seed:staff` — THE ACCOUNTS THEMSELVES. The
   roster is a JSON array of `{ username, fullName, password, pin?, roles }` piped in on STDIN,
   so no credential is written to the box or into shell history and you keep the only copy. The
   printed report — username, full name, roles, pin yes/no, created-or-already — IS the audit
   record, precisely because stdin leaves no file behind; it carries no password and no PIN, and
   a test asserts that by execution. Idempotent. It REFUSES, before writing anything at all, an
   unknown role key, a role step 2 has not created, and an existing username whose password or
   PIN differs from the roster's — there is no credential-reset flow in this system yet, so a
   silent overwrite would be the one way to lock a real user out of a live hospital. GIVE EACH
   PERSON A `pin`: without one they cannot use the sub-2-second PIN fast-switch at a shared
   terminal, which is the whole reason ward terminals need not share a session. Roles are
   ASSIGNED here and GRANTED in step 2 — this script never changes what a role may do. The two
   steps below both need the humans this step creates.
4. Activate the `opd_visit` definition (Class A, two-key): `GET /opd/definition` → post that exact
   JSON to `POST /workflow/definitions` as a user with `workflow.definitions.draft` →
   `POST /workflow/definitions/:id/approve` by an `owner`-role user AND by a
   `medical_superintendent`-role user → `POST /workflow/definitions/:id/activate` by a THIRD user
   with `workflow.definitions.activate` (drafter ≠ activator). No OPD visit can be opened before this.
5. Enter departments, rooms, doctors (by username — the user must exist) and weekly schedules in
   the admin screen `/opd/admin`.
6. `PUT /opd/config`: the hospital letterhead and the danger ranges reviewed and signed off by
   clinical staff at UAT; slot length and follow-up window if they differ from 10 min / 7 days.
7. Display board: open `/opd/display?rooms=<roomIds>` on the counter TV and click Start ONCE —
   browser speech needs a user gesture before it may speak.

## Realtime (WebSocket) protocol

One endpoint, `/ws`, on the same host and port as the HTTP API (`kernel/realtime/`). The client
sends JSON text frames:

- `{"type":"auth","token":"<the same bearer session token HTTP uses>"}` — MUST be the first frame,
  within 5 s, or the server sends `{"type":"error","code":"auth_timeout"}` and closes with 4001. The
  token is never put in the URL: proxies log query strings.
- `{"type":"subscribe","topics":[…]}` / `{"type":"unsubscribe","topics":[…]}` · `{"type":"ping"}`.

The server replies `{"type":"authed","userId"}` · `{"type":"subscribed","topics"}` ·
`{"type":"unsubscribed","topics"}` · `{"type":"pong"}` ·
`{"type":"error","code":"unauthorized"|"auth_timeout"|"bad_message"|"forbidden_topic","topics"?}`,
and pushes `{"type":"event","topic","name","seq","occurredAt","payload"}`. A partially forbidden
subscribe list is answered BOTH ways: the allowed topics come back `subscribed`, the rest as
`forbidden_topic`.

Topics are namespaced by a registered prefix, each carrying the permission a subscriber must hold
(checked per subscribe, so agents — which hold no permissions — cannot subscribe):

| Topic | Permission | Pushed on |
|---|---|---|
| `queue:<doctorId>:<serviceDate>` | `opd.queue.read` | the doctor-day's queue, vitals, visit and consultation events |
| `display:<roomId>` | `opd.display.read` | the same events for that room's doctor-day |
| `encounter:<encounterId>` | `opd.visits.read` | that encounter's own events |

**Pushes are HINTS, not the source of truth.** Every subscribing screen also polls its read model
every 15 s, so a dropped socket or a missed frame costs seconds of freshness, never correctness.

**Multi-process by construction.** Fan-out reads the `events` table through a per-process tail
(cursor over `events.seq` with a look-back window for out-of-order commits and a bounded dedupe
set), never an in-memory emitter — so an event appended by ANY process reaches EVERY process's
sockets, and the gateway needs no sticky sessions and no broker.

## Web app: OPD screens (Plan 07)

Six screens ride the `apps/web` scaffold from Plan 05 (React 19, Tailwind 4, shadcn/ui, TanStack
Router/Query, i18next hi/en, Vitest). The Shell's OPD nav links render for EVERYONE — the client
holds no permission model of its own; the server's 403 on the underlying route is what actually
decides who may use a screen.

| Route | Screen | Expected role(s) |
|---|---|---|
| `/opd/appointments` | Appointments — slot grid, booking, day list, reschedule/cancel, needs-rebooking, check-in with the printed token slip | `front_office`, `front_office_supervisor` (read-only for `doctor`, `opd_admin`) |
| `/opd/desk` | OPD desk — walk-in visit opening, today's arrivals check-in, live queue overview, abandon, the supervisor's E2 transfer | `front_office`, `front_office_supervisor` |
| `/opd/vitals` | Vitals desk — worklist, band-aware capture, danger flags, quick allergy | `vitals_desk`, `doctor` |
| `/opd/consult` | Consultation — live queue with call/skip/start, patient panel, note + Rx editor, completion, printed e-Rx | `doctor` |
| `/opd/display[?rooms=<roomIds>]` | Token display board — waiting-room TV board with bilingual speech calling | `display` (a kiosk account holding only `opd.display.read`) |
| `/opd/admin` | OPD masters — departments, rooms, doctors, weekly schedules, leaves | `opd_admin` |

See the OPD module's permission table above for the exact grant per route.

**Shortcuts.** Global (bound once in `keyboard.tsx`, mounted in the authed Shell): `/` search ·
F2 new patient · Alt+M merge · Alt+A approvals · Alt+P appointments · Alt+D OPD desk · Alt+V
vitals · Alt+C consultation. The consultation screen additionally binds its OWN screen-local
shortcuts (a `useEffect` keydown handler private to that screen, not `keyboard.tsx`): Alt+N call
next · Alt+K skip · Alt+S start / issue (context-dependent) · Alt+Enter complete.

**The display board's Start button.** `/opd/display` (optionally `?rooms=<comma-separated room
ids>`, no filter ⇒ every session of the day) boots into a gate showing only a Start button — no
`WebSocket` connects and no board data is fetched until it is clicked. Browsers refuse speech
synthesis (and may refuse socket-driven audio) without a prior user gesture, so Start supplies
that gesture: afterwards the board's `GET /opd/queues/board` fires, the socket subscribes to
`display:<roomId>` for each room in scope, and a `queue.called` frame speaks the token twice —
Hindi first (`hi-IN`), then English (`en-IN`) — while patching that room's NOW SERVING
immediately, ahead of the next poll. The board shows token, room and doctor ONLY — never a
patient name or UHID (§14); go-live runbook step 7 above covers deploying it to the counter TV.

**Realtime pushes are hints.** Every OPD screen — the display board included — BOTH subscribes to
its realtime topics AND polls its read model every 15 s (`refetchInterval: 15_000`); a missed or
delayed WebSocket frame costs a screen seconds of staleness, never correctness.

## Billing module (Plan 08)

The fourth domain module: `apps/core/src/modules/billing/` owns the money spine — invoices,
credit notes, the receipts+allocations ledger, cashier sessions, refund vouchers, tender
reconciliation and the daily close. Other modules import ONLY from `modules/billing/index` (or
consume its events); billing itself reads no OPD, patient or tariff table directly — every
cross-module read goes through `modules/opd/index`, `modules/patients/index` or
`modules/tariff/index`.

**The ledger, in three sentences.** Money in is one instrument: append-only `receipts` (mixed
cash/UPI/card tenders) and append-only `allocations` (receipt → invoice, `apply` or `reverse`) —
nothing in the ledger is ever updated or deleted, and a `receipts` row with nothing allocated
against it IS a patient advance. Settlement (`unpaid|partial|settled`) is DERIVED —
`netPayable − credited (live credit notes) − allocated`, floored at zero — never a stored status
column, which is what keeps the six-table immutability below total. Partial settlement is
first-class, not an edge case: dues and advances are the SAME mechanism, clearing dues needs no
special permission because taking money is always safe, and the two acts this module actually
gates are issuing an invoice UNSETTLED (`billing.credit.extend`, capped, approval above cap) and
shrinking a receivable (`billing.credit_note.issue` with its own cap/approval, or a
`billing.refund.*` voucher, approval-gated always).

**Structural immutability.** `invoices`, `invoice_lines`, `credit_notes`, `credit_note_lines`,
`receipts` and `allocations` carry a `BEFORE UPDATE OR DELETE` trigger that raises — six tables,
proven by migration (0012), not by convention. The module's mutable surface is exhaustively:
`receipt_tenders` (the E-25 lifecycle state), `refund_vouchers` (`issued → paid`),
`cashier_sessions` (`open → closing → closed`), `document_series.next_no`, `billing_config`,
the `daily_closes` claim row, and `idempotency_keys` (a claim updated once with its result).
Every document series is per-fiscal-year and row-locked (`INV/26-27/000001`), and every threshold
below is `billing_config` DATA a CA reviews — never a code constant.

**Idempotency (`Idempotency-Key`, optional header, migration 0013).** The eight
document-CREATING writes — `POST /billing/invoices`, `/billing/receipts`,
`/billing/receipts/:id/allocations`, `/billing/invoices/:id/credit-notes`, `/billing/refunds/request`,
`/billing/refunds`, `/billing/refunds/:id/pay`, `/billing/eie` — accept an `Idempotency-Key`
header. The key is claimed with `INSERT … ON CONFLICT DO NOTHING` **before** the work, so a
concurrent duplicate never reaches the write path at all; recording it afterwards would be too
late, because by then both requests have issued a document. A replay returns the **original**
result rather than a refusal — a cashier who reloads mid-payment must see the receipt she already
took — and the stored request hash is what makes that safe: the same key against a *different*
body answers `409 idempotency_key_reused` instead of an unrelated document. A write that FAILS
releases its key, so a corrected retry may reuse it. The header is optional and a request without
one behaves exactly as before; the web client mints one per submit attempt, in one place.
Uniqueness is per `(actor, route, key)`, so one cashier's key can never replay another's.

**Events** (all `module: "billing"`, exactly twenty names): `invoice.issued` ·
`invoice.credit_extended` · `receipt.recorded` · `payment.received` · `advance.received` ·
`allocation.reversed` · `credit_note.issued` · `refund_voucher.issued` · `payment.refunded` ·
`cashier_session.opened` · `cashier_session.closed` · `variance.flagged` ·
`cash_threshold.warned` · `cash_threshold.blocked` · `tender.reconciled` · `tender.mismatched` ·
`degraded_mode.changed` · `document.entered_in_error` · `charge.orphan_flagged` · `day.closed`.
The dispatcher runs on the worker's clock as of Plan 08.5 (see **Worker process** below), but
every billing approval stays check-on-execute BY DESIGN — the loop existing does not change it
(Global Constraint 1). Billing screens (Plan 08 pipeline C) poll rather than subscribe — there are
still no billing realtime topics.

**The pay-before-consult gate.** `modules/opd/consultation.ts` carries a keyed guard registry
(`registerConsultStartGuard`, dependency-inverted so OPD ships with zero billing import); billing's
`OnModuleInit` registers `billing_fee_gate` against it. A `new`/`renewal` visit with no
settled-or-credit-extended fee invoice refuses `startConsultation` with `OpdError
"consult_gate_refused"` (409, carrying `{ guard, code: "fee_unsettled" }` in `detail`); `revisit` is
FREE and always passes. `runDailyClose`'s orphan scan is the safety net for anything the counter
missed — nothing auto-charges.

### Route table (31 routes, one controller, `@Controller("billing")`)

| Method | Route | Notes |
|---|---|---|
| POST | `/billing/invoices` | issue (receipt + credit lane inline) |
| POST | `/billing/invoices/preview` | price a draft, persist nothing |
| GET | `/billing/invoices` | list, filter `patientId`/`encounterId` |
| GET | `/billing/invoices/:id` | detail + derived settlement |
| GET | `/billing/invoices/:id/print` | letterhead, lines, settlement, signed QR |
| POST | `/billing/invoices/:id/credit-notes` | `refund` \| `clearance_discount` \| `correction` |
| GET | `/billing/invoices/:id/credit-notes` | list for one invoice |
| GET | `/billing/visits/:encounterId/fee-quote` | the D8 branch + a priced preview |
| POST | `/billing/receipts` | standalone receipt (advance lane) |
| GET | `/billing/receipts` | list, filter `patientId` |
| POST | `/billing/receipts/:id/allocations` | apply toward one invoice (partial allowed) |
| POST | `/billing/allocations/:id/reverse` | append the mirror `reverse` row |
| POST | `/billing/eie` | mark a receipt entered-in-error; reverses its live allocations |
| GET | `/billing/patients/:patientId/balance` | advance + outstanding + dues |
| GET | `/billing/patients/:patientId/dues` | unsettled invoices, oldest first; also admits `billing.dues.patient.read` (owner ruling 2026-09-30) |
| POST | `/billing/refunds/request` | files the mandatory refund approval: `billing_refund` (billing manager) up to ₹25,000.00, `billing_refund_owner` (owner) above it; the note names the bill and credit note |
| POST | `/billing/refunds` | issue the voucher (check-on-execute) |
| POST | `/billing/refunds/:id/pay` | disburse; payee identity required, every method |
| GET | `/billing/refunds` | worklist, filter `patientId`/`status` |
| POST | `/billing/sessions` | open (one live session per cashier) |
| GET | `/billing/sessions/current` | the caller's own open/closing session |
| POST | `/billing/sessions/:id/close` | denominations → counted, variance, approval if any |
| POST | `/billing/sessions/:id/confirm-close` | check-on-execute against the granted variance approval |
| GET | `/billing/sessions` | worklist, filter `cashierUserId`/`status` |
| POST | `/billing/recon/upload` | `{ csv, source }` statement match |
| GET | `/billing/recon/mismatches` | the open mismatch worklist |
| GET | `/billing/day-book` | receipts by mode, invoices, CN, vouchers, degraded breakout |
| GET | `/billing/gstr1` | `(sacCode, rateBps, exempt)` groups from STORED line heads |
| GET | `/billing/config` | the D-17 row |
| PUT | `/billing/config` | admin patch, validated before write |
| PUT | `/billing/degraded` | the E-24 toggle |

Error body: the OPD convention `{ statusCode, message, code, detail? }` (billing is a new module;
patients/tariff keep their own ratified `code: message` string bodies — neither side is
realigned).

### Recommended permission grants

**`pnpm --filter @hmis/core seed:roles` WRITES this table** — it stopped being a recommendation
an operator transcribes by hand in Plan 11d. `apps/core/test/seed-roles.test.ts` parses the table
below and the OPD table above and compares them, cell for cell and in both directions, against
the seed's role model, so a transcription error fails the build rather than the pilot. The last
row's `/ .decide` shorthand is EXPANDED by that parser into two `approvals.*` permissions; a
parser that skipped it would agree with the seed vacuously.

`billing.credit.extend` guards no route of its own — it is checked INSIDE the issue transaction,
on the same `POST /billing/invoices` a plain issue uses. Every other permission below maps
one-to-one to a route above.

| Permission | cashier | billing_manager |
|---|---|---|
| `billing.invoice.issue` | ✓ | |
| `billing.invoice.read` | ✓ | ✓ |
| `billing.credit.extend` | ✓ | |
| `billing.receipt.record` | ✓ | |
| `billing.credit_note.issue` | ✓ | |
| `billing.refund.request` | ✓ | |
| `billing.refund.pay` | ✓ | |
| `billing.session.own` | ✓ | |
| `billing.allocation.reverse` | | ✓ |
| `billing.session.read` | | ✓ |
| `billing.recon.upload` | | ✓ |
| `billing.reports.read` | | ✓ |
| `billing.config.write` | | ✓ |
| `billing.eie.mark` | | ✓ |
| `approvals.requests.read` / `.decide` | | ✓ |

The split follows the owner's ruling that taking money and issuing a routine bill is a cashier's
ordinary work; the two acts that need a second set of eyes — issuing UNSETTLED and shrinking a
receivable — stay cap/approval-gated (D2/D4/D6) rather than walled off the cashier entirely, so
the counter can act under the cap without waiting on a supervisor. Reversing an allocation,
voiding a document (EIE) and reconciling statements are back-office corrections, not counter
actions, so they sit with `billing_manager` alone; `billing_manager` is also the `approverRole` on
all five billing approval types (below), so it needs the generic approvals permissions too.

Owner ruling of 2026-09-30 gives `billing.dues.patient.read` to the `front_office` and
`front_office_supervisor` roles and to no other role in the model. It is the front desk's view of
ONE patient's dues on the patient profile — amount due, bill number, date — and it admits exactly
one route, `GET /billing/patients/:patientId/dues`, which also still answers `billing.invoice.read`.
The desk does NOT get `billing.invoice.read`: that string opens the whole invoice list, every
receipt and the dues worklist, and the ruling withholds it. It appears in neither table above
because it guards no route of its own; the guard admits it beside the primary (`alsoAdmits`).

Plan 09's four `membership.*` strings appear in neither table above, and are assigned by that
plan's DD18. Reading and recognising an instrument (`membership.instrument.read`,
`membership.instrument.recognise`) and REQUESTING a grace-honor (`membership.grace_honor.request`)
go to `front_office`, `front_office_supervisor` and `cashier` — the roles that already register the
patient and issue the invoice, because a member's benefit not applied at the moment of billing
cannot be applied afterwards without a credit note, an approval and a queue. APPROVING a
grace-honor (`membership.grace_honor.approve`) sits with `billing_manager` alone, the role that
already approves every other billing exception, so the desk that asks can never be the desk that
grants.

RC-2 adds a fifth `membership.*` string, `membership.instrument.enrol`, which appears in neither
table above either. It is the other half of the counter's authority: `membership.instrument.recognise`
is APPLY, which the clerk holds, and this is ENROL, which the clerk must not — the seat that honours
a card cannot mint one. It goes to `front_office_supervisor` and `membership_admin` and deliberately
NOT to `front_office`. It guards `POST /membership/instruments/enrol`, which refuses with
`sales_disabled` while `MEMBERSHIP_SALES_ENABLED` is off and owner ruling O-15 on opening the sales
lane is unanswered — a door that exists and is locked, which is the distinction
`membership.catalog.manage` is still parked for failing. Everything else that phase declares — the membership catalog, the holder-book import, the
reconcile queue, and all seven `partners.*` strings — is deliberately ungranted and recorded in
`NOT_YET_MODELLED` with its reason: no role model for them is published anywhere, the catalogs are
config rows loaded at commissioning rather than maintained by a human at a route, and every lane
they guard ships structurally OFF pending the owner's ruling on the CA/counsel register.

### Go-live runbook (owner steps, once per environment)

1. `pnpm --filter @hmis/core seed:billing` — the `billing_config` row (dev-placeholder
   thresholds), roles `cashier`/`billing_manager` (created, not granted), and the five approval
   types below. Idempotent.
2. **CA review, every threshold against its statutory anchor** — `billing_config` is DATA, never a
   code constant:
   - `cashWarnPaise` / `cashBlockPaise` — **§269ST**: cash receipts of ₹2,00,000 or more from ONE
     person in a day are prohibited; the seeded block sits AT that ceiling with a warn step below
     it so the counter sees it coming.
   - `panThresholdPaise` — **Rule 114B**: a single cash transaction (or connected transactions) of
     ₹50,000 or more needs the payer's PAN or a Form 60 declaration; the seeded default sits at
     that ceiling.
   - the rounding behaviour itself (no config — it is how `totalInvoice` computes
     `netPayablePaise`) — **§170 CGST Act**: round the tax invoice value to the nearest rupee,
     applied ONCE, to the invoice's raw total, never per line and never inside a credit note's own
     shares (D3/D4).
   - the 16-character invoice-serial ceiling (**GST serial numbering rules**) —
     `INV/26-27/000001` is 16 characters exactly; see watch item (a) below.
   - `refundBankAbovePaise`, `creditCapPaise`, `outstandingCapPaise`, `feeBps`,
     `reconTolerancePaise` carry no external statute — hospital policy, reviewed the same way.
3. Flip `caSigned: true` via `PUT /billing/config` once every threshold above is reviewed — but
   see watch item (b): the flip today is a paper record, not something the validate gate checks.
4. `pnpm --filter @hmis/core validate:billing` must print `ok=true` before the first live invoice
   (D-17) — it checks `chargeRules` against live `services`, the warn/block ordering and
   `seriesPrefixes` completeness through the SAME loaders the runtime uses (the M1 lesson); see
   watch item (a) for what it does NOT check.
5. Confirm the five approval types are registered (`seed:billing` does this; a re-run is a no-op)
   — `billing_credit_extension`, `billing_discount`, `billing_clearance_discount`,
   `billing_refund`, `billing_variance`, all `approverRole: "billing_manager"` — plus the owner's three,
   `billing_credit_owner`, `billing_refund_owner` (a refund above ₹25,000.00, owner rulings 2026-09-28 and
   2026-09-30, hospital-wide: pharmacy returns, OPD, lab, OT) and `billing_recon_charge_owner`.
6. Grant roles per the table above; every billing approval resolves to `billing_manager` — grant
   `approvals.requests.read`/`.decide` there too, or nobody can ever clear one.
7. **FY-rollover check, first week of April:** the series counters are per-`(seriesKey, fy)` and
   cold-start at 1 automatically — confirm the first April invoice of each series actually reads
   `.../27-28/000001`, not a continuation of the prior year's count.

**Five watch items carried from pipeline A — read before trusting the numbers above:**

(a) **`nextDocNo` pads to 6 digits unconditionally.** Serial 1,000,000 in a single fiscal year
    renders `INV/26-27/1000000` — 17 characters, one past the GST ceiling — with no runtime guard.
    `billing_config.seriesPrefixes` values are validated only as `z.string().min(1)`, no maximum,
    so an admin patch to `{ invoice: "INVOICE" }` produces a 20-character serial and
    `validateBillingConfig` still reports `ok: true`. Neither is a go-live blocker at Phase-1
    volumes, but nobody should assume the gate already catches this.
(b) **`validate:billing` returns `ok: true` on a config with `caSigned: false`.** D-17 frames the
    gate as the thing that blocks the first live invoice until the CA has signed off; today it does
    not read that flag at all. Until the gate is extended, step 3 above is the substitute: a human
    confirms the review happened before flipping the flag, because nothing currently verifies that
    the flip itself is honest.
(c) **The `billing_variance` approval carries no `amountPaise`.** The kernel's general shape
    (`requestApproval`) expects a positive `amountPaise` plus a `patientId` or `payeeId`; a session
    variance is signed (can be negative) and belongs to neither a patient nor a payee, so it rides
    the request note instead. The variance value is readable from the `variance.flagged` event and
    from `cashier_sessions.variance_paise` — never from the approval row itself.
(d) **Any non-zero variance locks the cashier out of ALL counter work**, not just session-close,
    until a `billing_manager` grants the variance approval: `beginClose` moves the session to
    `closing`, and every receipt/voucher-pay route requires the ACTING cashier's session to be
    `open`. Correct by design (a drawer under dispute should not keep taking money), but it is an
    operational surprise the first time a cashier meets it — train them on it before go-live, and
    make sure a `billing_manager` is reachable during counter hours.
(e) **`hmis_dev` already carries migrations `0011`+`0012` and a seeded `billing_config` row**
    (applied by pipeline A's `pnpm db:migrate` / `seed:billing`) — a fresh environment gets both
    from step 1 above; this note is only for anyone inspecting the shared dev database directly.

## Web app: billing screens (Plan 08)

Four keyboard-first screens ride the same `apps/web` scaffold as the OPD screens. As there, **the
client holds no permission model of its own** — every billing nav link renders for everyone, and the
server's 403 on the underlying route is what actually decides who may use a screen. A refusal is
rendered inline, in the server's own words, wherever the user was standing.

| Route | Screen | Expected role(s) |
|---|---|---|
| `/billing[?encounterId=<id>]` | Billing counter — fee quote, line editor with the live priced preview and its contest, mixed tenders, the credit lane, the printed invoice | `cashier` |
| `/billing/dues` | Dues & advances — one ledger: outstanding per invoice, partial dues clear, clearance discount, advance take/apply | `cashier` |
| `/billing/session` | Cashier session — open with a float, denomination count-down, variance and its approval wait | `cashier` |
| `/billing/office` | Back office — refund request/issue/pay worklist with guard flags, entered-in-error correction, statement reconciliation, day book, GSTR-1 | `billing_manager` |

`cashier` gets the counter, dues and session screens; `billing_manager` adds the back office and the
`billing_config` surface (`PUT /billing/config`, `PUT /billing/degraded`), and is the `approverRole`
on all five billing approval types. See the module's permission table above for the exact grant per
route — `/billing/office` reads `billing.reports.read` and writes through `billing.refund.*`,
`billing.recon.upload` and `billing.eie.mark`. Of these a cashier holds only
`billing.refund.request` and `billing.refund.pay`, so a cashier who opens the back office can file,
issue and pay a refund voucher but is refused the worklist read, the statement upload and the
entered-in-error correction.

**Money writes are single-flight, on both sides.** Every write button on the four screens is a
`SubmitButton` (`components/submit-button.tsx`): a `useRef` latch that flips synchronously, so two
clicks in one tick call the handler once — `disabled` is the affordance, never the guard. That
closes the double click inside one tab. It cannot close a duplicate DELIVERY of the same request,
so each attempt also mints one `Idempotency-Key` and every write it makes carries it; the server
claims that key before doing the work (see **Idempotency** above). A deliberate second submit mints
a NEW key and is a new attempt — the guard is against duplication, never against a cashier who
means it.

**Shortcuts.** Alt+B opens the counter (global, `keyboard.tsx`). The back office binds its own
screen-local digit keys — `1` refunds, `2` reconciliation, `3` day book, `4` GSTR-1 — which are
ignored while the focus is in a field, so typing an amount never changes tabs.

**The wedge-scanner lane (UAT item closed).** `PatientPicker`'s scan input accepts a keyboard-wedge
barcode/QR scanner as well as a paste: the buffer is an ACCUMULATOR and **Enter is the trigger**, so
a scanner that types a UHID in under 30 ms and a human who types the same UHID slowly both verify
through the identical call. The 500 ms idle timer only auto-CLEARS a stale buffer; it is not a speed
gate, and no scanner needs configuring beyond "send Enter after the payload". The input itself
carries `data-search-input`, so `/` focuses it on every screen that mounts the picker.

**Polling, not push.** Billing publishes no realtime topics this plan — deliberately. Every billing
screen refreshes its read model on the same 15 s convention as the OPD screens
(`refetchInterval: 15_000`): the counter's fee-quote sidebar, the dues balance, the cashier's own
drawer, and the back office's refund and mismatch worklists. A money worklist that is seconds stale
is correct; one that is wrong is not.

**Degraded-tender mode (E-24).** When `billing_config.degraded_tender` is on, a UPI or card tender
needs a **hand-typed reference** and the receipt is stamped `degraded: true`. Operationally that
means: the counter keeps taking money while the PSP terminal is down, the day book breaks the
degraded receipts out as their own figure, and reconciliation should be run against those first —
hand-typed references are where the ref that never matches comes from. Turn it off (`PUT
/billing/degraded`, with a reason) as soon as the terminal is back; nothing turns it off by itself.

**Two operating notes the screens render rather than hide.** A non-zero cashier-session variance
moves the drawer to `closing` and locks that cashier out of all counter work until a
`billing_manager` grants the variance approval (watch item (d) above) — the session screen says so on
screen. And a clearance discount is refused `over_cap` on any category with no cap rule configured,
which on a freshly seeded environment is EVERY category: the dues screen renders that as a
configuration message naming the category, not as a money refusal, because an administrator has to
add the cap rule in the tariff module before the lane works at all.

**The day book is read live.** `/billing/office` reads `GET /billing/day-book?day=` rather than the
totals stored on `daily_closes`: `runDailyClose` computes its totals outside the claim transaction,
so a document that commits in that window is permanently absent from the stored close and no re-run
repairs it. The screen renders the API's figures **verbatim** — it folds nothing of its own, and the
GSTR-1 view likewise prints the stored per-line tax heads summed, never re-derived from a group's
taxable value (§170/§15.1: heads are summed, never recomputed).

## Membership, coupons and the channel ledger (Plan 09)

Two modules sharing one migration and no source file (DD1): `modules/membership` owns
instruments — plans, instances, covered members, entitlement counters, coupons, recognition, the
holder-book import and the reconcile queue; `modules/partners` owns counterparties — partners,
versioned agreements, the accrual ledger, receivable expectations, statement reconciliation, aging
and the channel P&L. **Every plan, coupon, partner and agreement term is a CONFIG ROW loaded at
commissioning; nothing in `apps/` contains a plan code, a partner code, a commission rate, a card
price or a card number (DD3)** — a freshly migrated database has empty catalogs, checked by
`catalogs-empty.test.ts`.

### Web app: membership and partners screens (Plan 09)

| Route | Screen | Permission |
|---|---|---|
| `/counter/instruments` | Card recognition — lookup by card, phone or holder name; what a card and its coupons grant today; the honouring disclosure, in the server's own words | `membership.instrument.read` |
| `/counter/reconcile` | Holder-book reconcile queue — fuzzy-match candidates and cap-overflow members from an import, linked one click at a time (never auto-linked, E3); lapsed restores | `membership.reconcile.operate` (NOT_YET_MODELLED) |
| `/partners/receivables` | Partner receivables — the aging report (outstanding vs. confirmed, DD5), the 11h barcode-wedge slip lookup, statement import | `partners.receivable.operate` / `.ledger.read` / `.statement.import` (NOT_YET_MODELLED) |
| `/partners/pnl` | Channel P&L — cards active, member spend, commission payable, receivables expected/matched/disputed, net channel margin, one row per partner | `partners.pnl.read` (NOT_YET_MODELLED) |

As elsewhere, the client holds no permission model of its own — every nav link renders for
everyone and the server's 403 on the underlying route is what actually decides who may use a screen.

### The five structural-OFF flags (DD14) — what each gates, and what authorises the flip

Every one is `z.enum(["true","false"]).default("false")` (never `z.coerce.boolean()`, which reads
the string `"false"` as `true`) and every one is DEFAULTED, so no `.env` anywhere needs a new key.
The mapping from flag to CA/counsel register item is stated ONCE, here.

| # | Flag | Default | Gates | Lifted by |
|---|---|---|---|---|
| 1 | `MEMBERSHIP_SALES_ENABLED` | `false` | Selling an instrument at the hospital counter. **No code lane exists for it in this phase at all** — E-32's guardrails (no ER/bedside sale path, no sales figure at the counter, the honouring disclosure) ship regardless | Standing ruling: sales open a later phase. CA/counsel register item 4 (cooling-off refunds) attaches to THIS flag when that phase builds the sale lane |
| 2 | `MEMBER_BENEFITS_ENABLED` | `false` | Composing the membership and coupon `AdjustmentSource`s into `priceDraft` at billing (DD2) | **Not a legal gate** — DD8's operational order, in the runbook below |
| 3 | `COMMISSION_ACCRUAL_ENABLED` | `false` | The accrual consumer WRITING payable commission rows (it registers and advances its cursor either way, DD7 — this flag decides writes only) | CA/counsel register items 2 and 3 (O-8, owner) |
| 4 | `RECEIVABLE_COMMISSION_ENABLED` | `false` | Attribution issuance, statement import and matching | CA/counsel register item 2 (O-8, owner) |
| 5 | `COUPON_ISSUANCE_ENABLED` | `false` | Issuing NEW coupon codes (campaign creation). **No code lane exists for it in this phase at all** — nothing anywhere reads this flag, so flipping it opens nothing (independent review, MINOR 2). Redeeming an already-issued coupon is ON and unflagged | CA/counsel register item 5, advertising rules (O-8, owner) |

**ON and unflagged regardless of all five:** recognition, honouring an already-issued instrument,
entitlement consume/restore, redemption of an already-issued coupon, the holder-book import, the
reconcile queue, and the channel P&L above — it reads whatever rows exist, which is zero while the
CA-gated lanes are off, and it does not error.

### Go-live runbook (owner steps, once per environment)

**The order below is DD8's, and it is an order for a reason:** a counter discount cannot be
backfilled, so arming member benefits before recognition is genuinely live and the import is done
means either refusing a paying member outright or honouring their card off-system while the queue
catches up.

1. Deploy with all five flags at their default (`false`). Recognition, honouring, the holder-book
   import, the reconcile queue and the P&L already work — see the flag table's last line.
2. Grant `membership.instrument.read` / `.recognise` and `membership.grace_honor.request` to the
   front-office/cashier roles, and `.approve` to `billing_manager` (`seed:membership` does the role
   creation; the grants are the table above the billing permissions section). **Also grant
   `membership.import.run` and `membership.reconcile.operate`** — both ship in `NOT_YET_MODELLED`
   (DD18) on purpose, so `POST /membership/import/holder-book` and `/counter/reconcile` are
   reachable by NOBODY until this step. Skipping it does not fail loudly; it leaves an operator
   looking at an empty screen or a 403 with no obvious cause.
3. Run the holder-book import (`pnpm --filter @hmis/core import:holder-book`, or the route above
   once granted) against the owner's real partner book. It is an OPERATOR command, never a deploy
   step — `docker/prod/deploy.sh` does not run it, deliberately, the same reasoning that keeps
   `seed:admin` out.
4. Clear the reconcile queue at `/counter/reconcile` — every fuzzy-match candidate and cap-overflow
   member the import could not link by itself (E3: nothing here is ever auto-linked; a human names
   the patient or dismisses the row).
5. Flip `MEMBER_BENEFITS_ENABLED: true`. From here a member's card is honoured inside the bill
   itself, not only at the recognition screen.
6. **When O-8 clears a CA/counsel register item, grant the matching `partners.*` permissions
   (all seven ship in `NOT_YET_MODELLED`) and flip the matching flag together** —
   `partners.attribution.issue` / `.statement.import` / `.receivable.operate` / `.ledger.read`
   before `RECEIVABLE_COMMISSION_ENABLED` (register item 2); nothing extra is needed for
   `COMMISSION_ACCRUAL_ENABLED` beyond the flag itself (register items 2 and 3), since the accrual
   consumer has no route of its own. `partners.pnl.read` and `partners.counterparty.manage` /
   `.agreement.manage` carry no O-8 gate — grant them whenever the owner wants the report visible
   or is ready to enter real partners and agreements (DD3).
7. **The FIRST deploy of this phase's code already runs `seed-cursors.js` (`deploy.sh`'s own seed
   step), and that seeds the new accrual consumer's cursor to the event log's CURRENT head — not to
   zero.** That is correct for a live delivery (nothing floods the worker at boot), but it means
   every payment the hospital takes between THAT deploy and the day `COMMISSION_ACCRUAL_ENABLED` is
   finally flipped is already behind the cursor and will never be picked up by ordinary dispatch.
   **Flipping the flag must be followed immediately by a `replayAccruals` run** (from the sequence
   number at or before that first deploy) or those payments never accrue — silently, with a clean
   exit code, because a backfill that ran with the flag still off reports a clean pass having
   written nothing (`replayAccruals` refuses outright with the flag off, precisely so this cannot
   be mistaken for success).
8. `COUPON_ISSUANCE_ENABLED` carries no ordering constraint of its own **because it carries no
   lane**: it is declared and defaulted, and nothing in `apps/`, `packages/` or `docker/` reads it
   (three occurrences, all in `kernel/config.ts` and its test). Flipping it changes no behaviour.
   It is here so the issuance lane a later phase builds is born gated rather than retrofitted —
   the same reason row 1 exists. Register item 5 gates that phase, not this flag.

**Watch items — read before trusting a number on any of these screens:**

(a) **DD11's merge-duplicate reconcile reason has no producer.** `patient_match_queue.reason` lists
    `merge_duplicate`, but detecting it means instrumenting `modules/patients/` at the point a
    merge executes, which no task in this phase owns. The column and the reconcile screen are
    ready; nothing writes that reason yet.
(b) **An imported card's COUNTED entitlements have no writer either.** Nothing this phase ships
    inserts an `entitlement_counters` row from the holder-book import — an imported card grants its
    plan's PERCENTAGE benefits (which need no counter) and no counted benefit (e.g. "3 free
    consults") until a later phase rules the shape of `membership_plans.entitlements`.
(c) **The E-32 queue perk is CONFIGURABLE and VISIBLE this phase, but not yet ACTED ON.**
    `membership_plans.queue_perk` is surfaced at recognition and rendered at the counter, but
    nothing in this phase writes `opd_queue_entries.perk = true` — that write belongs in
    `modules/opd/queue.ts`, which no task here touches. A plan configured with the perk will say so
    at the counter and change nothing about queue order until a later phase fills it in.
(d) **A bill that wins ONE entitlement on MORE lines than the member holds is refused WHOLE** —
    concretely, a member with one free consult left, billed for two consults on one invoice, cannot
    be invoiced at all until the clerk splits the bill. That refusal (`entitlement_exhausted`) is a
    typed 409 carrying its own reason, not a bare 500 — a close remediation to the frozen
    `billing.controller.ts`, landed outside any one task's Files list because that file is frozen
    to the whole phase. It is inert until `MEMBER_BENEFITS_ENABLED` is flipped (step 5).
(e) **An unknown counterparty on a holder-book import surfaces as a raw 500.** The foreign key on
    `holder_book_imports.counterparty_id` is what refuses it; `MembershipErrorCode`'s closed union
    carries no typed code for "counterparty not found" this phase.
(f) **An agreement amendment is a NEW version effective from a FUTURE instant — never an edit to a
    live version's `terms`, and never a version backdated behind an invoice the ledger has already
    priced.** Nothing in the schema forbids either mistake today (`partner_agreements` carries no
    append-only trigger and no `effective_from >= now()` check); both silently reprice or
    double-accrue money DD6's snapshot already settled. Train whoever enters agreement data on this
    before the first real amendment.
(g) **Two operators must not import statements for the same partner at the same time.** The
    open-claim lookup inside statement import takes no row lock, so two concurrent imports quoting
    the same referral can each confirm it — a real, measured race with no code-level guard in this
    phase.
(h) **Setting `counterparties.status = 'terminated'` alone stops nothing.** O-7's "new accruals
    stop at the term date" is implemented as CLOSING the active agreement version's
    `effective_to` — the status column by itself changes no arithmetic. Terminate a partner by
    closing their agreement window, not only by flipping the status.
(i) **`cardsActive` and `memberSpendPaise` on the channel P&L are NOT flag-gated and can be
    non-zero while every CA-gated number on the same row reads zero.** That is not a bug — cards
    can circulate and members can spend while the hospital and a partner are still waiting on O-8 —
    but it is worth saying once so nobody reads a partner's "0" commission row as "no activity".
(j) **When running the replay from step 7, flip the real `COMMISSION_ACCRUAL_ENABLED` environment
    variable — never rely on `replayAccruals`'s own `{ env }` option to arm it.** The option only
    gates the refusal at the TOP of the replay; the writer underneath it (`handleAccrualEvent`)
    reads `process.env` directly, with no argument. A caller who arms the backfill only through the
    option while the process environment still has the flag off gets exactly the failure the
    refusal exists to prevent: every row returns `disabled` and the job reports a clean pass having
    written nothing.

## Formulary and prescribing safety (Plan 16a)

Five tables — `formulary_salts`, `formulary_medicines`, `formulary_medicine_salts`,
`formulary_interactions`, `formulary_staging` — and one rule that explains all of them: **identity
is the active MOIETY, not the salt form.** "diclofenac sodium" and "diclofenac potassium" are one
row (`diclofenac`), because a patient allergic to one is allergic to the other.

Before this module the allergy guard was a bidirectional substring match over free text, and its
own doc-comment named its expiry. It catches "Penicillin G" from an allergy to "penicillin" and
misses **Augmentin**, because nothing in the system knew that Augmentin is amoxicillin +
clavulanic acid and that amoxicillin is a penicillin. Drug–drug interaction and duplicate-therapy
checks were not weak — they were impossible.

**Prescribing is never blocked by formulary coverage** (spec design law 1). A free-text line stays
legal forever; a line the formulary does not recognise simply gets the legacy substring check and
no more. The formulary earns trust by growing, not by gatekeeping — which is also why the per-line
"not in formulary" notice stays silent until coverage crosses 80% of the last 30 days' prescribed
lines.

**Permissions (owner ruling, 2026-08-26): the formulary is curated at the pharmacy and read by every prescriber.**
`formulary.manage` and `formulary.staging.review` go to `pharmacy` — the spec
says *pharmacist-gated*, and a mined composition reaches a live table only when a pharmacist admits
it, one item at a time. `formulary.read` goes to `pharmacy` and `doctor`, because prescribing
consumes the master that dispensing curates. Note that `pharmacy` is one of the roles `seed:roles`
creates with grants and no holders, so this mints live authority to nobody until a pharmacist
account exists.

**Permissions (owner ruling, 2026-10-02): a drug monograph is written at the pharmacy and reviewed by a physician.**
`formulary.monograph.review` goes to `medical_superintendent` and not to `pharmacy`: the Drugs and
Therapeutics Committee's rule is that the reviewer is not the department that wrote the text. Saving a
monograph stays under `formulary.manage`; nothing reads a monograph until it is reviewed.

**Permissions (decision 0053, #618): the CRK formulary is drafted by a model and signed by Pharmacology.**
CRK signing has its own permission, `formulary.crk.sign`, held by one new role, `pharmacology_reviewer`, which also
holds `formulary.read`. It is the Pharmacology department's reviewer-only seat: it opens a drafted entry beside its
sources, edits it and signs it (name, designation, date), renews it every 12 months, and holds no stock, sale or
patient string. A high-alert medicine needs a second signature from a different reviewer. Signing a CRK entry and
reviewing the pharmacy's drug monograph (`formulary.monograph.review`, the physician's act) are separate acts with
separate holders: neither seat performs the other's. The owner names the faculty and residents who hold the role;
it is created with grants and no holders.

**Mined data is never authority.** `formulary_staging` is a lookup dictionary, not a review queue:
the pharmacist types a name, gets the mined record pre-filling composition and schedule, verifies,
and admits. Nothing is bulk-approved, staging rows are invisible to every resolution path, and the
review UI renders payloads as text only — scraped content is untrusted and the reviewer is a
privileged user.

## Resource registry (Plan 13)

**Every physical place and station in the hospital lives in ONE tree**, `resources`, with
`resource_status_history` beside it. Floors, wards, halls, rooms and beds are the five KERNEL kinds;
theatres, stores, benches, analyzers and devices are the five the later modules claim. It is a
KERNEL subsystem (`src/kernel/resources/`) rather than a module — it owns no journey and is consumed
by OPD, the mini-OT, pharmacy, lab, housekeeping and IPD alike — and it carries a §4 manifest for
the same reason `kernel/ops` does: the manifest seam is where permissions are declared.

**`opd_rooms` is gone.** It was a private OPD table, and Plan 13 exists because OPD had privatised
the part of resource state that existed. The migration preserves every room id (they are ULIDs, so
`opd_doctor_schedules.room_id` and `opd_queue_sessions.room_id` needed no value rewrite — only their
foreign key's target changed), and OPD's `listRooms` / `createRoom` / `updateRoom` keep their
external shape over a mapper: `floor` reads `attributes->>'floor'` and `active` reads
`status !== retired`.

**There is no `active` boolean and there never will be.** One state column cannot disagree with
itself; a row that is `active: false` and `status: 'available'` is a row the bed board reads wrong.
Each kind declares its own vocabulary on its manifest — including `onRelease`, which for a bed is
**`cleaning` and not `available`**, because that field IS the discharge cascade and a bed that
returned straight to available would put the next patient in an uncleaned one.

**The tree is cycle-bounded and depth-bounded at the write path** (`MAX_RESOURCE_DEPTH = 6`),
because Postgres cannot express "not my own ancestor". There is deliberately no legal-parent-kind
matrix: containment rules belong to the owning module, not to the registry.

**Permissions (Plan 13 / DD14): the registry is read by the role that already reads the room book.**
`resources.read` guards the three read routes (`tree`, `board`, `history`) and goes to `opd_admin`
alone. It creates no new authority — that role already holds `opd.masters.read` and
`opd.masters.manage` over the same rooms. There is no `resources.manage`: registry master writes
keep going through OPD's existing `opd.masters.manage` routes, and the first module that needs a
registry write route declares and mounts its own permission with it.

## Materials — items, vendors, stores and the stock ledger (Plan 14)

The first tables in this system that know a box of anything exists: what an item IS, who supplied
it, which batch it belongs to, when it expires, what MRP is printed on it, **and who owns it**. One
module owns one ledger; pharmacy, the mini-OT and the lab are all CALLERS of it, never owners of a
second one. Stock lives at a location, and every location is a resource of kind `store` in the Plan
13 registry — central stores, sub-stores, the OT's consignment bin, and one `IN-TRANSIT` store per
site that a two-sided issue moves through.

**Permissions (Plan 14 / DD11): the storekeeper receives, the head is accountable, and the
pharmacist signs the drug verdict.** Eleven strings across three roles, and the split is the phase's
one RBAC decision. `materials_head` is ACCOUNTABLE — what the hospital may buy, whom it may buy
from, whose stock is frozen — and holds all eleven. `storekeeper` is an OPERATOR and holds six:
receive the lorry, move stock, read a shelf. `pharmacy` gains the QC verdict for drugs plus the two
read halves that make a verdict informed, because an item is the shelf side of a medicine the same
role already curates.

`materials.grn.capture` and `materials.grn.qc` are two strings for what is one desk today, and that
is deliberate: capture records what came off the lorry so the lorry can leave, and the verdict is a
separate act. The SoD pairs the procurement spec names — PO-approver/GRN-receiver,
custodian/counter — cannot be built until a purchase order (14b) and a cycle count (14c) exist, and
a two-key rule needs a second approving actor this deployment does not yet have. The permission
split is what those pairs will hang on.

**Two-person GRN is a SETTING (owner ruling 2026-09-30), OFF by default.** Stock → Stores settings in the
pharmacy office (`GET`/`PUT /materials/settings`; the write needs `materials.stores.manage`) holds "Require
a different person to QC a goods receipt than the one who captured it". Off, the capturer may check and
post their own GRN and the worklist marks it "Checked by the same person who captured it". On, `runGateQc`
and `postGrn` refuse the capturer with `grn_same_person` — on the screen, the opening-stock script and a
controlled-cabinet receipt alike. Each change appends `store_settings.changed` (from, to, who). The screen
recommends turning it on once a second trained person is on every shift.

| Permission | materials_head | storekeeper | pharmacy | accounts_officer | ward_incharge | services_supervisor |
|---|---|---|---|---|---|---|
| `materials.items.read` | ✓ | ✓ | ✓ | | | |
| `materials.items.manage` | ✓ | | | | | |
| `materials.vendors.read` | ✓ | ✓ | | | | |
| `materials.vendors.manage` | ✓ | | | | | |
| `materials.stores.manage` | ✓ | | | | | |
| `materials.stock.read` | ✓ | ✓ | ✓ | | | ✓ |
| `materials.grn.capture` | ✓ | ✓ | | | | |
| `materials.grn.qc` | ✓ | | ✓ | | | |
| `materials.stock.issue` | ✓ | ✓ | | | | |
| `materials.stock.receive` | ✓ | ✓ | ✓ | | ✓ | ✓ |
| `materials.recall.manage` | ✓ | | | | | |
| `materials.counts.manage` | ✓ | | | | | |
| `materials.counts.perform` | ✓ | ✓ | ✓ | | | |
| `materials.po.raise` | ✓ | | ✓ | | | |
| `materials.bills.manage` | ✓ | | ✓ | ✓ | | |
| `materials.bills.accept_difference` | ✓ | | | | | |
| `materials.payments.prepare` | ✓ | | | ✓ | | |
| `materials.payments.record` | ✓ | | | ✓ | | |
| `materials.returns.manage` | ✓ | | ✓ | | | |
| `materials.returns.approve` | ✓ | | | | | |
| `materials.writeoffs.manage` | ✓ | | | | | |
| `materials.items.merge` | ✓ | | | | | |

`owner` gains nothing new: the vendor bank-change approval reaches the owner through `approvals.*`,
which that role already holds, and a `materials.*` string for it would be a second door to one
decision. Both new roles are created by `seed:roles` with grants and **no holders** — the `pharmacy`
precedent — so this table mints live authority to nobody until a storekeeper account exists.

**Plan 14c's first slice adds blind counts, and the custodian/counter pair with them.**
`materials.counts.manage` goes to `materials_head` alone: schedule, review, close and cancel.
`materials.counts.perform` goes to all three roles, but the act chooses the counter. It never picks
the person who scheduled the count, or anyone who moved stock at that store in the last 30 days, so
a storekeeper counts the pharmacy and a pharmacist counts the main store. No count posts an
adjustment: writing a variance off needs a second key, and runbook O1 is open.

**Ward par (WM-2 #983, #1008, 2026-10-28) gives `ward_incharge` `materials.stock.receive`** and nothing else: the
ward's par top-up is a materials indent raised from the ward's own store (`WARD-<ward code>`), and the in-charge is
that store's receiving side. Stores issue the indent; the in-charge receives it at the ward.

**The transfer screen (2026-09-17) gives `pharmacy` `materials.stock.receive`**: the stores issue and
the dispensary acknowledges what reached its shelf, the two signatures of an indent voucher. The act
refuses the issuer as the receiver, and a store that names its keepers is received into only by one
of them, so the pharmacy, not the storekeeper, confirms a transfer into `PHARM-OPD` or `PHARM-RETAIL`.

**Pharmacy parity P2 adds the purchase order, and `materials.po.raise` goes to `materials_head` and `pharmacy`.**
The pharmacist and the materials head draft, edit, submit, send and cancel an order and set an
item's min, reorder and max at a store; the storekeeper receives against it and raises none. There
is no `materials.po.approve`: the approval is the approvals engine's, `materials_po_approval` to
`materials_head` up to ₹50,000 and `materials_po_approval_owner` to the owner above it (both
defaults the owner may change), and the kernel refuses whoever submitted or drafted an order
deciding it. Whoever approved an order cannot receive its GRN (`po_approver_grn_receiver`).

**Pharmacy parity P3 pays the supplier, and adds four `materials.*` strings.** `materials.bills.manage`
goes to `materials_head` and `pharmacy`: the pharmacist enters the supplier's bill from the GRN the
agent prefilled and matches it three ways. `materials.bills.accept_difference` is the head's alone and
accepts a bill held outside the match tolerance (1% or ₹10, whichever is larger), with a reason and
never by whoever entered it. `materials.payments.prepare` and `materials.payments.record` go to
`materials_head` and `pharmacy_incharge`: they prepare the payment run and record each vendor paid.
There is no `materials.payments.authorise`: the owner authorises through `materials_payment_run_approval`,
the preparer can never authorise (`payout_preparer_payout_approver`), and whoever authorised a run
cannot record it paid (`payment_authoriser_recorder`). All of these are defaults the owner may change.

**Pharmacy parity P4 sends stock back to the supplier, and adds three `materials.*` strings.**
`materials.returns.manage` goes to `materials_head` and `pharmacy`: they draft the return of expired,
near-expiry, recalled or damaged stock (the agent drafts one per vendor from the expiry list) and
dispatch an approved one, which moves the stock out and issues our debit note.
`materials.returns.approve` is the head's alone, and never for a return the head drafted; whoever
approved a return cannot dispatch it (`return_approver_dispatcher`). The vendor's credit note is
recorded under `materials.bills.manage`, and a credit short of the debit note also needs
`materials.bills.accept_difference`. `materials.writeoffs.manage` goes to `materials_head` and
`pharmacy_incharge`: they raise the destruction write-off of stock that cannot go back, and the
medical superintendent approves it through `materials_stock_adjustment`, the route a count's
variance takes. `pharmacy_incharge` also gains `materials.recall.manage` to act on a drug alert. All
of these are defaults the owner may change.

**Pharmacy P6 merges a duplicate item, and adds one `materials.*` string.** `materials.items.merge` goes
to `materials_head` alone: the head raises "merge this duplicate into the item that stays" with the
reason, and carries it out once the medical superintendent has approved it through
`materials_stock_adjustment` (never the head who raised it). The stock on hand and the open work move
to the item that stays; the history stays written against the duplicate. This is a default the owner
may change.

**Two approval types, registered by `seed:materials` in the deploy path.**
`materials_near_expiry_acceptance` (approver `materials_head`, 240-minute SLA) gates posting a GRN
line whose residual shelf life is short; `materials_vendor_bank_change` (approver **`owner`**,
always, 1,440 minutes) gates changing where a supplier's money goes, and stamps a seven-day
cooling-off that this phase records and a later one enforces. An approval type reaches a deployment
only through a seed script, which is why that seed is in `deploy.sh` and not in a runbook.

## Mini-OT — the day-care spine (Plan 15)

The hospital could register a patient, consult, prescribe, bill and hold a consignment implant in a
store. It could not operate on anyone. This module is spec §11.16-A at one-theatre scale: a booking
that cannot skip its gates, a theatre that cannot be double-entered, counts that cannot be typed as
"correct", an implant scan that is a ledger fact in the same transaction, a recovery bay that cannot
be double-assigned, and a discharge bill composed from the ledger under `min(tariff, MRP, ceiling)`.

The unit is ONE theatre (`OT-1`, a registry resource of the module's own `theatre` kind), TWO
recovery bays (`RB-1`, `RB-2` — **kernel `bed` rows**, because `bed` is a kernel kind and a second
declaration is a boot error) and ONE consignment bin (`OT-CONSIGN`, a materials `store`). All four
are created by `seed:ot` in the deploy path, idempotently, and never through a screen: they are
fixed by the building rather than by a purchasing decision, and every write path needs them to exist
before the first booking.

**Permissions (Plan 15 / DD14): fourteen strings across six new roles, and three separations that
are the point of the module.** `ot_incharge` runs the list and holds eleven — but NOT
`ot.gates.override`, NOT `ot.definitions.manage`, NOT `ot.bill.compose`: the person under the most
pressure to start on time must not be able to wave a clinical gate through, redefine what the unit
may operate on, or bill for it. `surgeon` AND `anaesthetist` both hold `ot.gates.override`, because
a clinical override needs two DISTINCT actors holding those two roles — one role holding it would
make the two-key rule satisfiable by one person with two logins. `recovery_nurse` holds
`ot.discharge` and `ot_nurse` does not: a day-care patient leaves from the bay, and the person who
signs her out is the person who scored her.

| Permission | ot_incharge | surgeon | anaesthetist | ot_nurse | recovery_nurse | daycare_coordinator |
|---|---|---|---|---|---|---|
| `ot.definitions.read` | ✓ | ✓ | ✓ | | | ✓ |
| `ot.cases.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `ot.cases.book` | ✓ | | | | | ✓ |
| `ot.cases.cancel` | ✓ | | | | | ✓ |
| `ot.list.manage` | ✓ | | | | | ✓ |
| `ot.gates.satisfy` | ✓ | | | | | ✓ |
| `ot.gates.override` | | ✓ | ✓ | | | |
| `ot.cockpit.operate` | ✓ | ✓ | ✓ | ✓ | | |
| `ot.implants.scan` | ✓ | | | ✓ | | |
| `ot.counts.record` | ✓ | | | ✓ | | |
| `ot.recovery.operate` | ✓ | | | | ✓ | |
| `ot.discharge` | ✓ | | | | ✓ | |

Two strings are held outside that table, by roles that already exist: `medical_superintendent` gains
`ot.definitions.read` and `ot.definitions.manage` — the criteria whitelist, the privilege list, the
deposit policy and the PACU thresholds are what the unit is ALLOWED to do, which is a
clinical-governance decision and therefore that office's — and `billing_manager` gains
`ot.bill.compose`, because composing a discharge bill reads the ledger, applies the regulated clamp,
allocates the deposit and can raise a refund, which belongs with the role that approves every other
billing exception rather than with the desk that takes the cash. **The plan named a
`billing_counter` role for that grant; no such role exists anywhere in this system, and granting a
string to a role that does not exist would make it a permission nobody can ever hold.** All six new
roles are created by `seed:roles` with grants and **no holders**, the `pharmacy` and `storekeeper`
precedent.

**Permissions (Plan 17 / DD16): fifteen strings across four new laboratory roles, and four
separations that are the point of the module.** `lab.results.verify` is the `pathologist`'s alone:
DD11's separation of duties is enforced per RESULT ROW (`verified_by <> entered_by`), and a
technologist who could verify would make that row check the only thing between a keyed number and a
signed report. `lab_reception` holds NO `lab.results.*` at all — it is a counter that orders, bills,
prints and hands over, and a front-office login able to read every result in the building is exactly
the hole `restricted` and the alias rule exist to close. `phlebotomist` reads the worklist and
touches no result: the chair needs to know who is next and which tube, never a number.
`lab.reports.release_unpaid` was held by `billing_manager` alone, because releasing a held report is
a decision to carry a receivable and that is not the laboratory's to make (see the 2026-09-28
amendment below: the decision is now the owner's approval, and the counter performs it).
**Amended by the owner on 2026-09-02 (Plan 17c §7):** `lab_reception` gains
`approvals.requests.create` — the counter may raise the release request for a held report; the
billing manager still decides it — and the counter's report centre (`/lab/reports`) may render a
SIGNED report to print it, aliased and logged per read and only once the interlock allows the
hand-over; what stays refused is any result before signature and every list's restricted test names. **Amended 2026-09-28 (the owner's credit ruling, gap A3, and the §13 walk):** the release DECISION
is the owner's approval, and `lab_reception` gains `lab.reports.release_unpaid` to perform the approved
hand-over — the release is a print, and until then no role held both the print and the release, so a
held report could be released by nobody.

| Permission | pathologist | lab_technician | phlebotomist | lab_reception | lab_bridge |
|---|---|---|---|---|---|
| `lab.catalogue.read` | ✓ | ✓ | ✓ | ✓ | |
| `lab.catalogue.manage` | ✓ | | | | |
| `lab.instruments.manage` | ✓ | | | | |
| `lab.instruments.read` | | | | | ✓ |
| `lab.results.interface` | | | | | ✓ |
| `lab.instruments.operate` | | ✓ | | | |
| `lab.worklist.read` | ✓ | ✓ | ✓ | ✓ | |
| `lab.desk.operate` | | | | ✓ | |
| `lab.collection.operate` | | | ✓ | | |
| `lab.accession.operate` | ✓ | ✓ | | | |
| `lab.results.enter` | ✓ | ✓ | | | |
| `lab.results.verify` | ✓ | | | | |
| `lab.results.read` | ✓ | ✓ | | | |
| `lab.criticals.close` | ✓ | ✓ | | | |
| `lab.reports.publish` | ✓ | | | | |
| `lab.reports.print` | ✓ | | | ✓ | |
| `lab.reports.amend` | ✓ | | | | |
| `lab.reports.release_unpaid` | | | | ✓ | |
| `lab.orders.place` | ✓ | | | ✓ | |
| `lab.metrics.read` | ✓ | | | | |

**Lab numbers (owner request 2026-10-13, #768).** `/lab/metrics` shows the lab's counts (orders,
tests, reports published and delivered, by source and by test) and its turnaround times (median and
90th percentile per report, per test step and per parameter), aggregate only and naming nobody.
`lab.metrics.read` is held by `owner`, `admin` and `pathologist`, and any other role may be granted it.

**Hospital numbers (owner request 2026-10-13, #777).** `/reports/numbers` gathers the lab's numbers
with imaging's and the pharmacy's, one tab each, a tab shown only to a holder of its permission
(`/lab/metrics` now opens its Lab tab). Imaging: orders, studies done, reports signed and handed over,
by source and by modality, with median and 90th-percentile times. Pharmacy: bills, sales, returns and
net (the sales register's own figures), prescriptions dispensed in full, in part or not at all, the
top ten items and the goods received; margin only for a holder of `pharmacy.reports.margin`.
`radiology.metrics.read` is held by `owner`, `admin` and `radiologist`, and any other role may be granted it.
`pharmacy.metrics.read` is held by `owner`, `admin` and `pharmacy_incharge`, and any other role may be granted it.

Thirty-four grants are held outside that table. **`doctor` gains `lab.orders.place`,
`lab.results.read` and `lab.catalogue.read`** — the doctor orders the test and reads the result, and
`lab.results.read` is the safety grant of the whole phase: the delivery interlock holds a printed
report until a self-pay balance settles and NEVER holds a clinician's read, which needs a permission
a doctor can hold without being able to key or sign anything. **`surgeon` and `ot_incharge` gain
`lab.orders.place` and `lab.catalogue.read`** (and `surgeon` also `lab.results.read`) for the
pre-op panel, which is ordered from the theatre rather than from an OPD chair. **`billing_manager`
gains `lab.reports.release_unpaid`**, as above. And the KERNEL's `orders.place`, `orders.read` and
`orders.cancel` are granted for the first time — to `doctor`, `pathologist` and `lab_reception` in
full, and to `lab_technician`, `phlebotomist`, `surgeon` and `ot_incharge` in part — because
`placeOrder` requires the kernel permission AND the kind's own, so either alone is authority over
nothing. **`orders.read.restricted` is deliberately NOT granted and stays the owner's Class-A
decision**: it buys the HIV order and the exposure-protocol source test that the ward's list omits,
and handing it out with `orders.read` would decide, without anyone noticing, that a role may read
every restricted investigation in the building. `lab_reception` also carries the front-office and
cashier strings its counter needs — `patients.register/read/update`, `billing.invoice.issue`,
`billing.invoice.read`, `billing.receipt.record`, `billing.session.own` — because DD6 posts the
money at ORDER time at that desk, and a desk that could place but not bill would be the split the
interlock exists to compensate for. `pathologist`, `lab_technician` and `lab_reception` each hold
**`billing.credit.extend`**, which is a measurement rather than a preference: `issueInvoice` refuses
an invoice leaving a remainder unless the caller holds it, and DD6 has the lab issue exactly such
invoices for the reflex, add-on and walk-in lines the counter never sees. All four new roles are
created by `seed:roles` with grants and **no holders**, the `pharmacy` and `storekeeper` precedent.

**Radiology and the PCPNDT register (Plan 18a T2) declare twenty permissions across four new roles,
and the SHAPE is three separations.** (Plan 18b T1 adds a twenty-first, `radiology.mwl.read`, and a
fifth role, `modality_bridge`, which is a MACHINE account holding that one string and nothing else —
the bridge that pulls the modality worklist must never be able to satisfy a safety gate.) `radiology.reports.sign` is the `radiologist`'s alone: the
technologist acquires and the radiologist reports, which is the division the whole department is
built around, and a `radiographer` who could sign would put a signature on their own work.
`radiology_receptionist` holds NO `radiology.gates.satisfy` — the person who books the scan and takes
the money does not get to record that the patient is not pregnant — and because the workflow engine
gates transitions on ROLE KEYS rather than on permissions, that role is also absent from the
`imaging_gate` definition's `open → satisfied` transition; withholding the permission alone would
have been a separation that did not hold. `pcpndt_incharge` holds `pcpndt.form_f.verify` and NOT
`pcpndt.form_f.write`: the in-charge verifies what others wrote, and an officer who could write and
self-verify a statutory declaration is a single point of failure with a criminal statute behind it.
`radiology.gates.override` is the radiologist's and is a different permission from `.satisfy` because
it is a different decision — DD7 makes the radiologist the second clinical opinion on a gate the
floor raised, and the override demands a reason and is evented.

| Permission | radiologist | radiographer | radiology_receptionist | pcpndt_incharge | modality_bridge | radiation_safety_officer | radiology_nurse | radiology_resident |
|---|---|---|---|---|---|---|---|---|
| `radiology.orders.place` | | | ✓ | | | | | |
| `radiology.worklist.read` | ✓ | ✓ | ✓ | | | | ✓ | ✓ |
| `radiology.schedule` | | | ✓ | | | | | |
| `radiology.checkin` | | ✓ | ✓ | | | | | |
| `radiology.gates.satisfy` | | ✓ | | | | | ✓ | |
| `radiology.gates.override` | ✓ | | | | | | | |
| `radiology.acquire` | ✓ | ✓ | | | | | | |
| `radiology.reports.write` | ✓ | | | | | | | ✓ |
| `radiology.reports.sign` | ✓ | | | | | | | ✓ |
| `radiology.reports.amend` | ✓ | | | | | | | |
| `radiology.reports.read` | ✓ | ✓ | | | | | | ✓ |
| `radiology.definitions.read` | ✓ | ✓ | ✓ | | | | | ✓ |
| `radiology.definitions.manage` | ✓ | | | | | | | |
| `radiology.devices.manage` | ✓ | | | | | | | |
| `radiology.bill_decisions.manage` | | | ✓ | | | | | |
| `radiology.criticals.ack` | ✓ | | | | | | | ✓ |
| `radiology.mwl.read` | | ✓ | | | ✓ | | | |
| `radiology.display.read` | | | ✓ | | | | | |
| `radiology.pacs.interface` | | | | | ✓ | | | |
| `radiology.pacs.reconcile` | ✓ | ✓ | | | | | | |
| `radiology.contrast.record` | ✓ | ✓ | | | | | ✓ | |
| `radiology.metrics.read` | ✓ | | | | | | | |
| `pcpndt.registrations.manage` | | | | ✓ | | | | |
| `pcpndt.registrations.read` | ✓ | | | ✓ | | | | |
| `pcpndt.form_f.write` | ✓ | | | | | | | |
| `pcpndt.form_f.read` | ✓ | ✓ | | ✓ | | | | |
| `pcpndt.form_f.verify` | | | | ✓ | | | | |
| `aerb.registers.manage` | | | | | | ✓ | | |
| `aerb.registers.read` | | | | | | ✓ | | |
| `aerb.doses.read` | ✓ | ✓ | | | | ✓ | | |
| `aerb.incidents.read` | ✓ | | | | | ✓ | | |

**Plan 18-S RS8b adds the eighth column, `radiology_resident` (RS5 took the seventh), and no permission.** A DNB/MD
resident drafts, may issue a PRELIM to the treating doctor for ER/STAT work, and telephones and closes
a critical call, so the role holds `radiology.reports.write`, `.read`, `.sign`, `radiology.criticals.ack`,
`radiology.worklist.read` and `radiology.definitions.read`. It holds `.sign` so that it can reach the
signature at all — **a resident's signature is `awaiting_cosign`, never `signed`**, and
`publishReport` refuses `cosign_required` until a `radiologist` co-signs under their own second factor
(`cosignReport`, which also refuses the resident co-signing their own). That separation is enforced on
ROLE KEYS in `reports.ts`, the way the workflow engine separates the gate: withholding a permission
could not have expressed "may sign, but not finally". The resident holds NO `radiology.reports.amend`
(an amendment is a consultant's signed correction), NO `radiology.gates.override` and NO
`pcpndt.form_f.write`.

**Plan 18c T1 adds the sixth column and the last three rows.** The AERB registers are their own
module (`aerb`) for the reason `pcpndt` is: the cath lab and radiation oncology owe an equipment
licence and a dose row to the same file, and neither should have to install a department to write
one. `radiation_safety_officer` is a statutory seat and holds **no clinical string at all** — the
recommended appointee is a senior radiographer who will also hold `radiographer`, and the separation
survives that because a QA failure blocks the machine through the resource registry rather than
through whichever hat the person is wearing. `aerb.doses.read` is deliberately a THIRD permission
rather than part of `.read`: the twelve-month cumulative-dose nudge belongs on a radiologist's study
screen, and the licence file, the QA book and the badge register do not. **18-S RS11 adds
`aerb.incidents.read`** for the same reason: the radiation incident register is the radiologist-in-
charge's to know about (the department's HOD), the licence file is still not, and recording or
closing an incident stays `aerb.registers.manage`, the RSO's pen.

Thirteen grants are held outside that table. **`doctor` gains `radiology.orders.place` and
`radiology.reports.read`** — the referring clinician orders the scan and reads the REPORT, and not
`radiology.worklist.read`, because the worklist is a departmental queue and a doctor browsing every
scan in the hospital is the read the alias rules exist to prevent. **`billing_manager` gains
`radiology.bill_decisions.manage`**, alongside the receptionist, because a repeat film and a contrast
escalation are questions answered in money and that is the money office's call. `radiologist` and
`radiographer` each gain the kernel's `orders.read`, and `radiology_receptionist` gains
`orders.place` and `orders.read` — `placeOrder` requires the kernel permission AND the kind's own, so
either alone is authority over nothing. `radiology_receptionist` also carries the counter strings its
desk needs — `patients.register`, `patients.read`, `billing.invoice.issue`, `billing.invoice.read`,
`billing.receipt.record`, `billing.session.own` — the `lab_reception` precedent, for the same reason:
a desk that could schedule but not bill would be a split with nothing to compensate for it. It does
NOT gain `patients.update` or `billing.credit.extend`: imaging bills at the counter before the scan,
so no imaging path issues an invoice that leaves a remainder. All four new roles are created by
`seed:roles` with grants and **no holders**, the `pharmacy` and `storekeeper` precedent.

**Plan 18-S RS3 (the imaging front desk) adds one permission and three grants.** `radiology_receptionist`
gains `radiology.checkin`: the owner-approved board makes opening the patient at the desk on the day of
the slot the check-in (presence is derived, no button records it), and the `imaging_study` definition
already named `radiology_receptionist` on `scheduled → checked_in`. Check-in OPENS the gate set and
satisfies nothing, so the desk still cannot record that a patient is not pregnant. The new
`radiology.display.read` guards the imaging waiting-hall board (`GET /radiology/display`), the OPD
board's pattern: **`display` gains `radiology.display.read`** — the same kiosk TV account shows either
hall's board — and the receptionist holds it to turn the TV on.

**Plan 18-S RS4 (the Setup station) adds one permission and one grant.** `radiology.devices.manage`
guards the machine register — registering an imaging machine, setting its DICOM AE title, and taking it
out of service with a reason (`/radiology/setup/*`) — and the Setup station's books and prices reads.
**`radiologist` gains it**, the same holder as `radiology.definitions.manage`: the department's head
answers for what its machines are and whether they may be booked. It is NOT a QA power: a machine
`qa_blocked` by a failed QA is released only by the radiation safety officer's passing QA record, and
the register refuses to walk a machine out of `qa_blocked` (or out of `retired`) whoever asks.

**Plan 18-S RS5 (the prep & safety bay) adds one permission, one role and seven grants.** The new
**`radiology_nurse`** column is the bay's nurse (DECIDED — the top-Indian-hospital standard seats a
radiology nurse at prep): she holds `radiology.worklist.read`, `radiology.gates.satisfy` and the new
**`radiology.contrast.record`**, and the `imaging_gate` definition names her on `open → satisfied` so
the engine agrees with the guard. She holds **no `radiology.gates.override`**: the override stays the
radiologist's, and the bay ASKS for one through the approvals spine (`imaging_gate_override`, approver
`radiologist`). `radiology.contrast.record` guards the contrast injection and the contrast reaction,
split off `radiology.acquire` so the nurse who injects can record it without starting or finishing an
acquisition; `radiologist` and `radiographer` hold it too, so nobody who could record contrast before
lost it. Because the radiologist now answers an approval type, **`radiologist` gains
`approvals.requests.read` and `approvals.requests.decide`** — the approvals spine's rule that every
approver role can open and answer its own queue.

**Plan 18-S RS12 (the PACS seams) adds two permissions and three grants.** `radiology.pacs.interface`
is a MACHINE permission: the bridge on the Orthanc host posts the archive's study-arrived notices and
Radiation Dose SRs to `/radiology/pacs/*`, and **`modality_bridge` gains it** beside
`radiology.mwl.read` — still no clinical string, because an arrival writes image counts and a dose
report writes a receipt, and the dose register is written only when the technologist presses Send.
`radiology.pacs.reconcile` is the PACS inbox — attaching an archive study that no accession and UHID
could claim to the study it belongs to, or rejecting it, always with a reason — and **`radiologist`
and `radiographer` each gain it**: the technologist knows who was on the table, and nothing is ever
attached by a patient's name.

**The OPD dispense counter (Plan 16c T1) declares four permissions and one new role, and the SHAPE
is the Pharmacy Act.** `pharmacy.dispense.scheduled` — the hand-over of a dispense carrying a
Schedule H or H1 line — is the `pharmacy` role's alone: the Pharmacy Act 1948 §42 reserves the
completion of such a dispense to a registered pharmacist, and the new `pharmacy_assistant` (doc 16
role 25c) may claim, verify-assist and pick but holds no `.scheduled`, so `handOver` refuses the
transition rather than trusting a screen to hide it. `pharmacy.sale_items.manage` — bridging a drug
item to the tariff service it is billed as — is the pharmacist's too, because a wrong bridge is a
wrong price on every strip that item ever sells. The pharmacy manifest also CLAIMS the `medication`
order kind on the `P` series (`pharmacy_dispense`), which Plan 17 reserved by name.
**Pharmacy P2 adds the register of pharmacists, because a role is not a registration.**
`pharmacy.pharmacists.manage` goes to `pharmacy` alone. It lets the pharmacist in charge file and
end a colleague's state council registration, and the act refuses anyone filing their own. The
counter's verify, and the hand-over of a scheduled dispense, now also require the acting person to
hold a current registration on that register, whatever role the login carries.
**Pharmacy P5 lets the counter undo a paid dispense it cannot hand over.** `pharmacy` gains
`billing.credit_note.issue` and `billing.refund.request`, two grants outside the table. A registered
pharmacist cancels the billed dispense, credits its invoice in full and files the refund request.
The payout is still the cashier's, behind billing's approval, so `pharmacy` does not gain
`billing.refund.pay`.
**Pharmacy P17 decides who may print the H1 register with a sealed patient's real name.**
`pharmacy.register.read_sealed` goes to the new role `pharmacy_incharge` (the pharmacist named on
the drug licence, held with `pharmacy`), and to `owner` and `medical_superintendent`, who also gain
`pharmacy.register.read`. Every sealed row they read is logged as a sealed PHI access.
**Pharmacy P19 opens a walk-in retail counter, shut until its licence is recorded.**
`pharmacy.retail.sell` goes to `pharmacy`, which also gains `patients.register`, because every walk-in
bill names a registered person. `pharmacy.retail.manage` records the Form 20/21 licence; it goes to
`pharmacy_incharge`, and to `owner` and `medical_superintendent`.
**Pharmacy P20 lets a pharmacist enter what was dispensed on paper during an outage.**
`pharmacy.downtime.enter` goes to `pharmacy` alone: the pharmacist types in each downtime-kit sheet,
and the invoice is issued at entry.
**Pharmacy P9 gives the Schedule H1 register a reader.** `pharmacy.register.read` goes to `pharmacy`
alone, because the register lists patients by name and what they were given. It reads at most a
month at a time, logs one PHI access row per patient shown, and keeps a sealed patient's name
behind `patients.confidential.read`.
**Pharmacy parity P5 gives the office its reports, and adds two `pharmacy.*` strings.**
`pharmacy.reports.read` goes to `pharmacy_incharge`, and to `owner`, `materials_head` and
`billing_manager`: the sales and purchase registers, stock valuation, non-moving stock, the HSN
summary, GSTR-2B against the books and the activity view, all read-only.
`pharmacy.reports.margin` (cost, profit and margin) goes to `pharmacy_incharge`, `owner` and
`materials_head`, and never to the counter's `pharmacy` or to `billing_manager`. All of these are
defaults the owner may change.
`pharmacy.tally.export` (the TallyPrime export of the pharmacy's vouchers, and the ledger names it
uses) goes to `owner` and `billing_manager`, the accountant's desk; a default the owner may change.
**#1065 tells the owner the pharmacy's exceptions every morning (ruling 0097).** `pharmacy.exceptions.view`
(the office's Exceptions page of a day, and the 08:00 IST phone notification of yesterday's) goes to `owner`
alone; giving it to anybody else is a new ruling.
**Pharmacy P6 keeps narcotic, psychotropic and Schedule X drugs under the law, in a cabinet with two
keys.** `pharmacy.ndps.custody` (holding a key of the controlled-drug cabinet) goes to `pharmacy` and
`pharmacy_incharge`. `pharmacy.ndps.witness` (the second person at every movement into or out of it)
goes to both of them, and to `medical_superintendent` and `materials_head`, who witness but hold no
key. `pharmacy.licences.manage` (the RMI recognition, the Form 20F licence and the doctors trained
under NDPS Rules r.2(ib)) goes to `pharmacy_incharge`, `owner` and `medical_superintendent`. All are
defaults the owner may change.
**Pharmacy P6 lets the patient hear: a bill by SMS, and a refill reminder only if they said yes.**
`pharmacy.messages.consent` (recording, at the desk, whether the patient wants refill reminders or no
messages at all) goes to `pharmacy` and `pharmacy_incharge`. `pharmacy.messages.manage` (the DLT
template ids, the WhatsApp template names and the pharmacy's phone on the office's Messages side) goes to
`pharmacy_incharge` and `owner`, who contracts the provider. Both are defaults the owner may change.
**Pharmacy stage D1 reports adverse drug reactions to PvPI, and every report writes the patient's allergy.**
`pharmacy.adr.record` (reporting a suspected adverse drug reaction on the PvPI form) goes to `pharmacy`,
`pharmacy_incharge` and `doctor`. `pharmacy.adr.manage` (WHO-UMC causality, sent to PvPI, closed) goes to
`pharmacy_incharge` and `medical_superintendent`. Both are defaults the owner may change.
**Pharmacy stage D2 logs medication errors and near misses, blame-free.**
`pharmacy.incidents.record` (logging a medication error or near miss, NCC MERP A–I) goes to `pharmacy`,
`pharmacy_assistant`, `pharmacy_incharge` and `doctor`. `pharmacy.incidents.review` (root cause, action taken,
closed; the only grant told the reporter's name) goes to `pharmacy_incharge` and `medical_superintendent`.
Both are defaults the owner may change.
**Pharmacy stage D3 logs the fridges twice a day, and an excursion holds the cold stock.**
`pharmacy.coldchain.record` (reading a fridge: current, min and max) goes to `pharmacy`, `pharmacy_assistant`
and `storekeeper`. `pharmacy.coldchain.manage` (adding and editing fridges, closing an excursion by releasing
or writing off each held batch) goes to `pharmacy_incharge` and `materials_head`.
Both are defaults the owner may change.
**Pharmacy stage D5 adds the role `antimicrobial_steward`, held with a clinical role.** It holds
`pharmacy.antimicrobial.approve` (reading a restricted-antimicrobial request's prescription line and prescriber)
and the approvals pair `approvals.requests.read` and `approvals.requests.decide`, because it is the approver of
`pharmacy_restricted_antimicrobial`. A steward may not approve their own prescription.
**Owner rulings 2026-09-30 (money) give `pharmacy_incharge` the approvals pair** `approvals.requests.read`
and `approvals.requests.decide`, because it is the approver of `pharmacy_discount_incharge` (a sale discount above
10% and up to 25% of MRP). Above 25%, or worth more than ₹25,000 on one bill, `pharmacy_discount_owner` goes to the
owner. Nobody approves a discount they asked for.
**Pharmacy stage D4 checks the emergency trays: daily seal, monthly full, and after every use.**
`pharmacy.trays.check` (checking a tray, restocking a deficient one from `PHARM-OPD`, receiving a restock) goes to
`pharmacy`, `pharmacy_assistant`, `pharmacy_incharge`, `ot_nurse`, `recovery_nurse`, `radiographer` and
`daycare_coordinator`. `pharmacy.trays.manage` (setting up a tray, naming its keepers, keeping its list) goes to
`pharmacy_incharge`. Both are defaults the owner may change.
**Spec #1070 corrects a posted pharmacy bill's non-money details without cancelling it.**
`pharmacy.bills.correct` goes to `pharmacy` and `pharmacy_incharge`: the outside prescriber, the collected-by
attendant, a printed remark and the phone of the bill's message, within 30 days and always with a reason. Money,
lines, tax, tender and the patient never change, and the H1 register keeps its entry with the correction beside it.
A prescriber on a bill with a Schedule H/H1 line is corrected only by the in-charge, who did not sell it.
**Catalogue hygiene (#1069) holds a new drug item until somebody else approves it.**
`pharmacy.items.approve` (approving, correcting, rejecting or replacing a new drug item before it is sold, dispensed
or ordered, and reading the items view's data checks) goes to `pharmacy_incharge` and `materials_head`, and never
decides an item the same person added. A default the owner may change.

| Permission | pharmacy | pharmacy_assistant | pharmacy_incharge |
|---|---|---|---|
| `pharmacy.dispense.place` | ✓ | ✓ | |
| `pharmacy.dispense.read` | ✓ | ✓ | |
| `pharmacy.dispense.scheduled` | ✓ | | |
| `pharmacy.sale_items.manage` | ✓ | | |
| `pharmacy.sale_items.discount` | | | ✓ |
| `pharmacy.items.approve` | | | ✓ |
| `pharmacy.pharmacists.manage` | ✓ | | |
| `pharmacy.register.read` | ✓ | | ✓ |
| `pharmacy.register.read_sealed` | | | ✓ |
| `pharmacy.retail.sell` | ✓ | | |
| `pharmacy.retail.manage` | | | ✓ |
| `pharmacy.downtime.enter` | ✓ | | |
| `pharmacy.bills.correct` | ✓ | | ✓ |
| `pharmacy.reports.read` | | | ✓ |
| `pharmacy.reports.margin` | | | ✓ |
| `pharmacy.metrics.read` | | | ✓ |
| `pharmacy.ndps.custody` | ✓ | | ✓ |
| `pharmacy.ndps.witness` | ✓ | | ✓ |
| `pharmacy.licences.manage` | | | ✓ |
| `pharmacy.messages.consent` | ✓ | | ✓ |
| `pharmacy.messages.manage` | | | ✓ |
| `pharmacy.adr.record` | ✓ | | ✓ |
| `pharmacy.adr.manage` | | | ✓ |
| `pharmacy.incidents.record` | ✓ | ✓ | ✓ |
| `pharmacy.incidents.review` | | | ✓ |
| `pharmacy.coldchain.record` | ✓ | ✓ | |
| `pharmacy.coldchain.manage` | | | ✓ |
| `pharmacy.trays.check` | ✓ | ✓ | ✓ |
| `pharmacy.trays.manage` | | | ✓ |
| `materials.payments.prepare` | | | ✓ |
| `materials.payments.record` | | | ✓ |
| `materials.writeoffs.manage` | | | ✓ |
| `materials.recall.manage` | | | ✓ |

Ten grants are held outside that table. **`pharmacy` gains the kernel's `orders.place`,
`orders.read` and `orders.cancel`** because the claim at the counter PLACES the `medication` order
with the prescriber as the responsible clinician (the `lab_reception` shape), and `placeOrder`
requires the kernel permission AND the kind's own. `pharmacy` also carries the four cashier strings
its window needs — `billing.invoice.issue`, `billing.invoice.read`, `billing.receipt.record`,
`billing.session.own` — the `lab_reception` precedent, for the same reason: a counter that could
pick but not bill would be a split with nothing to compensate for it. It gains
`billing.credit.extend` only as the right to ASK: the owner ruled on 2026-09-28 that nobody but the owner
issues credit, so an OPD dispense is paid before the drug leaves unless the owner grants that exact amount on
credit (gap A3b). `pharmacy_assistant` gains `orders.read`, `patients.read` (the allergy
register at the window, Group B's reason) and `formulary.read`, and no billing string at all — the
aide picks, the pharmacist bills; the shelf it picks from is read for it by the counter's own routes. Both roles carry grants and, on this
deployment, **no holders** until a registered pharmacist is assigned.

**Spec #1068 — the pharmacy pickup board.** `/pharmacy/display` is the waiting-area TV: tokens being prepared and
ready for pickup, and no name, medicine or amount (the OPD board's rule).
`pharmacy.display.read` guards `GET /pharmacy/display` and is held by the kiosk `display` role alone, beside `opd.display.read`.

**Plan 07c T9 / DD14 — who may open the patient rows (owner ruling, 2026-08-29).** A new role,
`staff_auditor`, carries `staff.reports.read` AND `staff.reports.drill`, and it is assigned to **one
named person**. The obvious shortcut was to add the drill to `duty_manager`, which that person
already holds — and that would have handed patient rows from every shift to three people instead of
one, undoing the narrowness DD14 exists to create. A permission designed to be narrow must not be
widened by the convenience of an existing role. Every drill still writes a `staff_report.drilled`
row naming the auditor, the subject and the stated reason.

**Plan 07b O-1 — who covers a locked-out counter (owner ruling, 2026-08-29): the billing manager.**
A paise mismatch at close moves a cashier session to `closing` and locks that person out of all
counter work until a `billing_manager` grants a variance approval. Under ruling R-4 — one staffer on
the counter, because traffic is low — that closes registration and visit-opening too, and therefore
the hospital's front door. The control is correct and stays; what was missing was a named cover.
`billing_manager` gains the seven strings `counter-desk.tsx` actually calls to complete one walk-in
(`opd.masters.read`, `opd.queue.read`, `patients.read`, `patients.register`, `opd.visits.open`,
`billing.invoice.issue`, `billing.session.own`) as **standing** permissions rather than a temp-role
grant, because a cover that first needs a duty manager on site at 21:00 to arrange it is a cover
that exists on paper. It deliberately does NOT gain `billing.credit.extend`: this role approves
billing exceptions and a stopgap cover has no business creating one it could then approve. The
segregation that matters is untouched — `assertNotSodPair` compares the two PEOPLE on one approval,
so a manager covering a counter still cannot approve their own variance.

**FD-25 — the cashier's own seat (owner ruling, 2026-09-04).**
Owner ruling of 2026-09-04 gives the `cashier` the two strings its own screen actually calls.
`tariff.read` is the sharpest: `billing-counter.tsx`'s line editor calls `GET /tariff/services`,
which is guarded on it, and neither `cashier` nor `billing_manager` held any `tariff.*` string — the
only holders in the whole model were `doctor`, `owner` and `tariff_editor`. Nobody who actually
works the billing counter could read the service catalogue their own screen searches, so a cashier
who typed two characters into the line editor got a 403 and no explanation.

**Two further strings were granted here and have been removed (FD-25 close review, pass 1).** They
are recorded rather than deleted, because a go-live trainer who read the earlier version of this
paragraph was told something about this seat that is not true. `opd.visits.read` was justified as
"resolving `?encounterId=` to a person is an OPD read" — it is not: `billing-counter.tsx` imports
nothing from `opd-api`, and the fee quote it calls rides `billing.invoice.read`, which this role
already held. `opd.visits.open` was justified as FD-24's print pair, and **the cashier's screen has
no print rail**: the only caller of `listPrintJobs`/`reprintJob` in the tree is Desk One, which is
`front_office`. So a cashier cannot reprint a jammed receipt from `/billing`, and no training should
say otherwise. That string also guards `POST /opd/visits/:id/reclassify`, which changes the consult
fee band — at a money seat it would have let one actor lower a fee and then collect it.

`patients.read` is the one that needed a ruling rather than a decision, and it is why this paragraph
exists. `billing.controller.ts` documents the absence deliberately, and widening who may read
patient identity is a DPDP question — law, which is reserved to the owner alongside money and
procurement. Ruled **yes**, on the ordinary argument: the cashier already has the patient standing
at the window and reads their name off the bill being handed over. A counter that can take a
person's money but cannot say whose bill it is showing is not more private, only less accountable.
It gains no `patients.register`, no `patients.update` and nothing confidential — reading the
identity on the bill in front of them is the whole of the grant.

**Plan 07d T5 / DD6 — advised investigations (owner ruling O-2 of 07d, 2026-08-28).** `doctor`
gains `tariff.read`, because a doctor advising an ultrasound should be able to tell the patient what
it costs without walking them to the counter — and the price is the patient's first question. The
selections print on the prescription as **advised tests with prices**; they create no order, book no
sample and return no result, because there is no lab or radiology module in this system, and the
screen and the printed slip both say so rather than implying a pipeline that does not exist.
**`materials.stock.read`, the other grant DD6 names, is NOT made here**: the drug-availability panel
it serves is gated on who holds the `pharmacy` role, and a permission granted ahead of its feature
mints authority that reaches nothing.

**Plan 07c T9 / DD14 — the supervisor's named-staff view (owner ruling O-2, 2026-08-28).**
`front_office_supervisor` and `medical_superintendent` gain `staff.reports.read`, because a
supervisor asked why a department's throughput fell should be able to look without borrowing the
technical administrator's account. It buys the FIGURES only — counts, money, timings and a person's
comparison against their own median — and it cannot carry a patient, because the route returns
integers. **`staff.reports.drill`, which reveals the patient rows behind those figures, is granted
to NOBODY and is recorded in `NOT_YET_MODELLED`.** That split is the whole of DD14: a deployment
that handed both out together would have decided, without noticing, that every shift supervisor may
read every patient list in the building. Who holds the drill is a ruling for the person answerable
under DPDP — the `patients.confidential.read` precedent — and every use of it writes a
`staff_report.drilled` row naming the supervisor, the subject and the stated reason, so the audit
trail covers the auditor.

**The history horizon (owner ruling, 2026-09-14).** How far back a person may look is decided by who
they are, and it is a SECOND question from whose figures they may see. The floor is three months and
it is the absence of a grant, so `front_office` reaches a quarter of their own day and gains history
by being granted rather than by being exempted. `front_office_supervisor` gains
`staff.reports.history.year` and reaches one year, because "is this September normal" is a question
three months cannot be asked. `medical_superintendent`, `staff_auditor` and `owner` gain
`staff.reports.history.full` and are unbounded — hospital-level governance is not a one-year
question, and an audit that stops at a year is an audit with a date the subject can wait out.
**`owner` gains `staff.reports.read` here too, and that half is a defect being closed rather than a
decision being taken**: the role held no staff-report string at all, so the person carrying the
hospital's risk could not open the staff view. It does NOT gain `staff.reports.drill` — the horizon
widens how far back the owner may look, never what they may look at, and the patient rows stay with
`staff_auditor` under the 2026-08-29 ruling. Holding neither history string is the floor and holding
both is harmless: they are a lattice, not a switch, because roles combine and a role-to-horizon
table would need a `max()` across a person's holdings that nobody writes the first time.

**Nickname undo for the owner (owner ruling,
2026-10-09).** `owner` gains `opd.masters.manage` — the owner's words: *"nickname-Undo permission for
owner role: yes"*. The staff app's Learning page lists the medicine nicknames the suggestion system
learned this week, and taking one back or putting it back (`POST /opd/consult/nicknames/:id/undo`,
`…/restore`) has been guarded by this string since those routes shipped; the owner's role did not
hold it, so the owner's own list carried no Undo. The gate on the routes is unchanged. The string
also opens the rest of OPD masters to the owner (departments, rooms, doctors, schedules and leaves,
look-alike pairs, voice settings, the vocabulary map) — accepted, because he is the owner. The
Medical Superintendent's role does not gain it and reads the same list without the button. Seeding
the grant switches nothing on: nickname learning stays behind its own switch.

**The OPD day report (owner request and ruling,
2026-09-19).** `front_office_supervisor`, `medical_superintendent` and `owner` gain
`opd.reports.read`: the hospital's day department by department — appointments booked,
consultations completed, and each consultation counted as New (first time at the hospital), Revisit
or Renewal — and, per department, the list of patients consulted with name, age, sex, a short
address and the patient type, as a screen, a spreadsheet and a printable letterhead. The owner asked
for the patient list by name, so unlike `staff.reports.drill` this string DOES carry patient rows —
the difference being that it lists a DEPARTMENT's register for a day, not the patients behind one
colleague's shift. Confidential patients are aliased against the reader's own clearance, and every
department read writes `day_report.patients_listed` naming the reader, the day, the department, the
format and the row count before the rows leave.

**Consulted on paper (owner ruling,
2026-10-06).** Some doctors write on paper and never open the dashboard, so a patient they have seen
would sit "waiting" all day. `opd.consult.paper` closes a visit from the doctor's paper — a
photographed prescription slip filed against it, or the prescription typed from it — and goes to
exactly two seats, `opd_slip_desk` and `opd_scribe` (the owner's ruling B: "the slip desk and Desk
scribe"). `opd_slip_desk` is new and is the smallest role that works the slip desk: it reads
today's visits and the queue, photographs the page (`patients.update`), re-prints a slip, and holds
no typing, money or result string. `opd_scribe` additionally gains `formulary.read` and
`tariff.read`, the two reads the doctor's own screen uses to pick a catalogue medicine and to quote
an advised test, because the scribe now types both. Filing a slip without `opd.consult.paper` still
files it and closes nothing. A scribe clears no safety warning: a line that raises one is held for
the treating doctor. A visit closed this way is reopened by the supervisor's existing
`opd.queue.transfer`.

**The roster (phase R, the owner's "top-class backbone" of
2026-09-20).** `medical_superintendent` gains `roster.periods.manage`, `roster.periods.publish` and
`roster.read`; `owner` gains `roster.read`. A roster is a DRAFT until somebody publishes it, and
publishing is its own string because the person who drafts a unit's month (its senior resident) is
not the person who answers for it (its head): only a published roster is ever read by anything that
decides who to wake. **The three strings are checked at DEPARTMENT scope** — holding
`roster.periods.publish` for Orthopaedics is not holding it for Medicine — and a hospital-scoped
holding satisfies any department, which is how the medical superintendent covers the building.
Until the unit system gives a unit's own people their strings, a roster exists only because the
medical superintendent made it. The owner reads; the owner does not make the rota. **No agent, no
copilot and no scheduled job may ever publish, amend, approve or override one**, whatever it holds.

**Who is on now (20-U U5a, the roster's first screen).** `doctor`, `front_office`,
`front_office_supervisor`, `vitals_desk` and `opd_admin` gain `roster.read`, so the people who have
to reach a doctor can open `/roster/on-now`: per department, the unit on take and till when, who is
in the building, the faculty on call and the backup unit; the hospital-wide services; and the holes
in the next 24 hours. It is a READ — drafting and publishing stay with the medical superintendent —
and the board carries no phone numbers yet. A department whose units have no published roster says
so; it never lists the holders of a role as though they were on.

**Roster — the unit's month (20-U U5b).** `/roster/month` opens one clinical unit's month: the
proposer's draft (asked for on demand — the same draft the monthly job cuts on the 20th), one row per
person and one column per day, and a *Before you publish* list in which every validator finding is a
sentence naming the person and the day. A duty can be given to somebody else or left vacant; a
warning can be accepted, with a reason, by a holder of `roster.periods.publish`; **Publish stays
disabled, and says why, while a blocking finding stands** — the server's publish gate decides, and
the screen shows its count. No grant changes: anybody with `roster.read` can open the month, and
drafting and publishing remain the medical superintendent's until a head-of-department role exists.

**Staff attendance (owner ruling, 2026-10-09).** HMIS keeps a copy of the attendance machine's
records ("bioattend") and one permission guards the whole of it: `attendance.all.read` is everyone's
attendance, including people on the machine's list who have no login here. `owner`,
`medical_superintendent` and the new role `attendance_committee` hold it, and the committee role
holds nothing else. There is deliberately no team permission and none for oneself: a unit head or an
in-charge sees their own team because the team is computed from who they are, and every signed-in
person sees their own days — as one word a day (Present, Absent, Leave, Off, Partial, or Confirm for
a day with a single punch), without times. A request to meet about a Confirm day goes to whoever
holds `attendance_committee`; nobody is assigned to that role by any seed.

**Attendance register (owner ruling, 2026-12-10, #1175).** HR and payroll read everyone's attendance
by day, week, month and year, with check-in and check-out times and the minutes late, and download the
register and the year totals (each download is audited). The new role `hr_payroll` holds
`attendance.all.read` and nothing else; meeting requests still go only to `attendance_committee`, and
the admin role does not get it automatically. Nobody is assigned to it by any seed.

**HR staff records (owner ruling, 2026-12-10, #1178).** One record per person, with or without a login:
joining, dated job changes, notice and exit (access closes after the last working day), and the import of
existing staff. The new role `hr_head` holds `hr.staff.read`,
`hr.staff.manage` and `attendance.all.read`; `owner` and `medical_superintendent` hold `hr.staff.read`
and nothing more of HR. `hr_payroll` is unchanged, and login creation stays with the administrator.
Nobody is assigned to `hr_head` by any seed.

**HR case files (owner authorization, 2026-12-10, #1184).** Grievances, POSH complaints and discipline are
confidential files, each kind behind its own permission. `hr.grievance.manage` is held only by the new
role `grievance_committee`; `hr.posh.manage` only by the new role `posh_internal_committee`;
`hr.discipline.manage` by the new role `disciplinary_authority` and `owner`. `hr_head` holds none of the three: the
HR head is given `grievance_committee` and `disciplinary_authority` in Admin → Users. The admin role holds none of
the three, and nobody is assigned to the three new roles by any seed.

**Occupational health register (owner ruling, 2026-12-10, #1185).** Hepatitis B doses and titres, needle-stick
and splash exposures with PEP and their follow-ups, and the yearly health check. The new role
`staff_health_doctor` holds `hr.occhealth.manage` and nothing else, and nobody else holds it: not `hr_head`,
not `owner`, not the administrator. Any signed-in person linked to a staff record may report their own
exposure. Nobody is assigned to `staff_health_doctor` by any seed.

**Non-drug Stores (decision 0099, S1 #1111, 2026-11-18).** One master register for every item the
hospital keeps that is not a medicine, the central store `GEN-MAIN` and each department's shelves, on
the same item table and ledger as the pharmacy. `stores.masters.manage` is held by `materials_head`; the new roles
`department_store_incharge` (`stores.shelf.read`, `stores.shelf.work`) and `department_head`
(`stores.shelf.read`) hold nothing else. Both are assigned AT a department, never hospital-wide, and
every shelf act is asked at the shelf's department; nobody is assigned to either by any seed.

**Stores tickets (decision 0099, S2a #1112, 2026-11-18).** A department asks its supplying store on a
ticket (the materials indent), the head of department approves or declines it, the store's keeper
claims and issues it, and every step is an event the audit pack lists. `stores.indents.approve` is held
by `department_head` and `medical_superintendent`; `stores.nightstore.issue` by `duty_manager` and the new
role `nursing_supervisor`; `stores.audit.read` by `materials_head`, `medical_superintendent`, `owner` and the
new role `stores_auditor`, and the two new roles hold nothing else. The head approves AT its department;
the superintendent holds it hospital-wide as the stand-in ("for HOD"). Nobody is assigned to either new
role by any seed.

**Stores custody (decision 0099, S2b #1112, 2026-11-19).** Once a ticket is issued, every pair of hands it
passes through is a row nobody can change: the porter takes it by scanning the label on the issue voucher (or
typing its last four digits), the next porter by their own scan, and the department signs per line, accepted,
short, wrong or damaged. Wrong and damaged goods go back to the store and are never charged; a short waits in
transit against the last person who held it until the materials head marks it found, returned or lost (a loss
goes to the medical superintendent's approval). `stores.carry` is held by the new role `support_staff` (the
porter), which holds nothing else here and is assigned by no seed.

**Stores gate passes (decision 0099, S2c #1119, 2026-11-19).** Nothing leaves the hospital gate without a pass.
A returnable pass (repair, calibration, refill, loan) names the items, who they go to and the day they are due
back; the guard's scan moves the stock to an "out on pass" store and the scan on return brings it back, so it is
always somewhere on the books. A non-returnable pass stands only on a dispatched supplier return or a posted
write-off. The pass prints with a QR; the guard scans it or types its last four digits. Every scan is a row nobody
can change. `stores.gatepass.raise` is held by `storekeeper` and `materials_head`; `stores.gatepass.scan` by the
new role `security_guard`, which holds nothing else here and is assigned by no seed. The person who raised a pass
is refused as its scanner.

**Stores control tower (decision 0099, S3 #1113, 2026-11-19).** One board shows every open ticket in one of six
lanes (requested, approved, picking, in transit, delivered today, stuck), the clock that broke for a stuck one,
red cards, each department's shelf word under its floor, and the day's numbers; nothing on it is stored, it is read
from the tickets and the ledger each time. `stores.tower.read` is held by `materials_head`, `storekeeper`,
`medical_superintendent`, `duty_manager` and `owner`, and also gives the "Stuck" card on the home screen and the
owner's one line on the phone ("3 stuck · 4B, OT"). `stores.spend.read` adds the month's spend per department at
cost and is held by `owner`, `materials_head` and `medical_superintendent` only; a doctor never holds it. A minute
sweep nudges inside the hospital, once per ticket per step: the approvers at 45 minutes, the store when a pick is
late, the porter and the store when a leg passes 30 minutes. The copilot answers "where is my ticket" and six other
Stores questions by keyword, and its one act, a shelf's reorder, raises a ticket only after the person taps Send.

**Stores asset passport (decision 0099 Q3, 0101, S4a #1114, 2026-11-19).** Every unit of medical equipment, and
every IT or furniture unit bought at ₹5,000 or more, carries one QR label from the day it is received; cheaper
durables stay counted. The label opens the unit's passport on any phone: what it is, where it is, which department
holds it, its warranty, AMC and calibration dates with a word each, and its last five events. Where a unit is and
what it is doing is read from its events every time, never typed, and the units always agree with the stock books.
`stores.assets.manage` is held by `biomedical_engineer` and `materials_head`; `stores.assets.read` by
`materials_head`, `biomedical_engineer`, `medical_superintendent`, `stores_auditor` and `owner`;
`stores.assets.export` by the new role `accounts_officer`, which holds nothing else here and is assigned by no seed.
A department's own shelf staff read their own units without any of the three; anyone else who scans a unit sees only
whose it is and "Found here".

**Stores condemnation and disposal (decision 0101 Q5, S4b #1114, 2026-11-19).** A unit leaves the books only after the
condemnation committee signs, each seat once and on the phone: the user department's HOD, accounts, the materials head,
and biomedical for medical equipment. The medical superintendent then approves the write-off as today, and the owner
too when the unit cost more than ₹50,000 or its cost is unknown. Disposal is a scrap sale, a buy-back or an e-waste
recycler, and the guard's exit scan ends the unit's life; a lost unit is written off the same way, without a pass.
`stores.assets.condemn` is held by `department_head` (at its department), `accounts_officer`, `materials_head` and
`biomedical_engineer`.

**Stores buying desk, front (decision 0101, S5a #1115, 2026-11-19).** A department asks to buy a non-stock or capital
item on the phone and its HOD approves it in two taps, as a Stores ticket is approved; the medical superintendent stands
in, and an HOD may hand the approval to a colleague for at most 30 days. The request is banded by value (one quote up to
₹25,000, three quotes up to ₹5 lakh, the committee above that and for any medical equipment) and summed over 30 days so
that splitting cannot lower a band. Finance sets each department's month budget: a warning at 80 % and at 100 %, never a
refusal. A non-drug delivery's QC needs no pharmacist. A supplier "can quote" with PAN and GSTIN, and is "KYC complete"
with its papers, a bank account past cooling-off and the category approved.
`stores.purchase.request` is held by `department_store_incharge` and `department_head` (at their department);
`stores.buying.manage` by `materials_head` and `purchase_officer`; `stores.budget.manage` by `accounts_officer` and
`owner`; `stores.grn.qc` by `materials_head`, `biomedical_engineer` and `department_head` (at its department).

**Stores buying desk, by hand (decision 0101, S5b #1115, 2026-11-19).** The buyer groups approved requests, takes one
quote up to ₹25,000 (checked against the last price) or sends an RFQ to at least three suppliers, a tap that records
who sent it and hands over one PDF per supplier: HMIS mails nothing. Quotes stay sealed until the reply-by date or until
all are in; the comparative ranks landed cost with GST; an award that is not the lowest needs a reason, and only a
supplier with complete KYC is awarded. Above ₹5 lakh and for medical equipment every committee seat signs, then the
owner; any member may object or hand the seat over for a dated spell. The PO copies the award and is refused if it
differs; its own approval tier is unchanged. When the goods pass QC the requester's delivery ticket is raised by itself.
`stores.award.sign` is held by `materials_head`, `accounts_officer`, `medical_superintendent`, `biomedical_engineer` and
`department_head` (at its department, the user HOD's seat).

**Stores paying desk (decision 0101, S6a #1116, 2026-11-19).** Stores bills sit in pharmacy's one payables book. A
department confirms a service (laundry month, AMC visit, manpower) on its phone; that service entry is billed like a
GRN. Payment holds place themselves by rule on Stores bills (looks duplicate, unusual amount, bank changed recently, KYC
incomplete, above PO, goods not received); a held bill stays out of every payment run. Up to ₹50,000 the materials head
releases a hold with a reason, above that the owner; never on a bill they booked or whose PO they approved, and a bank
change's hold ends only with time. Pharmacy-only bills are not held until the owner switches that on after a dry run.
A NEFT, RTGS or UPI reference is checked for its shape and is never reused.
`stores.ses.confirm` is held by `department_head` and `department_store_incharge` (at their department) and
`biomedical_engineer`; `stores.holds.release` by `materials_head` and `owner`; `accounts_officer` also holds
`materials.bills.manage`, `materials.payments.prepare`, `materials.payments.record`, `pharmacy.tally.export` and
`stores.audit.read`.

**Stores tax on the bill (decision 0101, S6b #1116, 2026-11-19).** HMIS applies tax rules the hospital's chartered
accountant signs; it gives no tax advice. Each Stores or service bill line carries a GST input-credit mark (not available
by default; eligible or shared where the CA's table allows) and reverse charge. TDS is proposed only from a TDS table the
CA has signed (thresholds, the PAN-missing rate, lower-deduction certificates); with none signed, every bill books and
pays as before. A supplier declared for e-invoicing whose bill claims credit is held until its IRN is entered. The MSME
Act's clock (micro and small suppliers: 15 days from delivery, or the agreed days up to 45 with a signed agreement) and
TDS on goods are switches, off until the owner turns them on after a dry run. The Tally export books Stores lines to
category ledgers with department cost centres; a drug-only month's file is unchanged.
`stores.tax.manage` is held by `accounts_officer` alone.

**Stores stock planner (decision 0101, S7 #1117, 2026-11-19).** Each night, and again at every shelf use and receipt, the
planner works out each shelf item's use per day and warns before it runs out; it drafts one top-up per shelf for the
department's in-charge, who sends it as a normal ticket. It drafts central-store purchase requests for the materials head
and suggests par levels each quarter that only the materials head accepts. It never sends, approves or changes anything by
itself; automatic sending is off until the owner approves it for a department.
`stores.planner.manage` is held by `materials_head` alone.

**Medical camps (decision 0103, #1156, 2026-12-07).** The hospital runs free village camps, two a month. Staff register
and screen patients at the camp on a phone or laptop, the camp doctor records findings and the medicines given, and every
patient leaves with a printed card (3-inch thermal or A4) carrying a booked hospital slot and a camp pass: one free OPD
consult until the 15th day after the camp. At the hospital the pass makes the visit a free revisit, and the desk sees why.
A high-risk screening puts the patient on a follow-up call list due within two hours; a missed slot and an unused pass
join the same list. Patients who agreed get a WhatsApp or SMS message on camp day and a reminder the day before their
slot; everything stops when they visit or reply STOP. Each camp has a report of who came and what they spent, against
the camp's cost.
`camps.manage` is held by `front_office_supervisor` and `owner`; `camps.read` by `front_office`, `front_office_supervisor`,
`doctor` and `owner`; `camps.register`, `camps.pass.issue` and `camps.calls.work` by `front_office` and
`front_office_supervisor`; `camps.consult` by `doctor`. `vitals_desk` holds none: registering a patient is the desk's
work, so camp vitals staff work under the front-desk role.
`camps.dispense` is held by `pharmacy` and `pharmacy_incharge`: the camp's medicines leave the pharmacy store for the
camp's own store, are given there with their batch and the pharmacist's name, and the rest comes back, all in the
materials ledger.

**Copilot health (decision 0064, E0.1, 2026-10-10).** Every question put to the copilot leaves one
row in its ledger for 180 days — the masked question only, never a name or number typed into it —
and staff see a one-line notice saying so before their first question. One permission reads the
totals: `copilot.health.read` is held by `owner`, `admin`, `duty_manager`, `medical_superintendent` and the new role
`quality_manager` (the copilot steward), and the steward role holds nothing else but the halt switch. The page shows counts, routes,
timings, model calls and estimated AI spend for a day and never a per-person list; nobody is assigned to
`quality_manager` by any seed.

**Task engine (issue #713, decision 0072, 2026-10-12).** One engine runs every service request — a bed to
clean, a bag to collect, a patient to move: raised, offered to the least-loaded worker on duty, accepted
by exactly one, started, done, and checked where its kind says. Three permissions guard it.
`tasks.work` is held by the new role `support_staff` and nothing else; `services_supervisor` holds
`tasks.view`, `tasks.work` and `tasks.supervise`; `duty_manager` holds `tasks.view` and `tasks.supervise`
for the hours no supervisor is on. Nobody is assigned to either new role by any seed.

**Bio-medical waste (issue #724, decision 0072, 2026-10-12).** Every waste bag is tracked from the ward to the
common treatment facility, and the monthly report and the annual Form IV figures are read off the bag records.
Three permissions guard it. `support_staff` holds `bmw.handle` (generate a bag and its label, weigh, collect,
store); `services_supervisor` holds `bmw.view`, `bmw.handle` and `bmw.manage`; `admin` holds `bmw.view` and
`bmw.manage` for the annual report and never handles a bag.

**Linen (issue #728, decision 0072, 2026-10-12).** Par stock per ward from its beds and their class, soiled and
infected linen counted apart, laundry out and in with short deliveries recorded, and a weekly loss per ward and item.
Three permissions guard it. `support_staff` holds `linen.handle` (top up, soiled and infected returns, ward counts,
laundry out and in, borrowing, a condemn request); `services_supervisor` holds `linen.view`, `linen.handle` and
`linen.manage`; `admin` holds `linen.view` and `linen.manage` for par levels and condemn approvals and never
handles linen.

**Laundry floor (LD-1, issue #978, decision 0087, built 2026-10-26, awaiting owner review).** Pickups signed by the
runner and the ward, infected linen in sealed bags counted by tag, the in-house plant's machines and wash cycles, quality
check, theatre sets to CSSD, linen holds, and a bed that is ready only when it is made. Four permissions join linen.
`support_staff` holds `linen.plant` (the washermen run the machines); `services_supervisor` holds `linen.plant` and
`linen.qc`; `ot_incharge` holds `linen.cssd_receive` (signs for theatre sets at CSSD); `ward_nurse` and
`nursing_supervisor` hold `linen.handle` (seal bags, place holds), and `nursing_supervisor` and
`radiation_safety_officer` hold `linen.hold.release` (an MLC hold to the police; a radioactive hold, by the appointed RSO).

**Vendor laundry (LD-2, issue #979, decisions 0087 and 0092, built 2026-10-27, awaiting owner review).** Vendor
batches leave on an outward challan and come back against it piece by piece; a monthly vendor report, a recovery at
replacement cost only when the vendor is below par, the vendor bill checked against accepted pieces, staff uniforms and
the leavers' no-dues list, piece tags, chemical per kg washed, and the plant's licences. Four permissions join linen.
`services_supervisor` holds `linen.vendor` (the vendor desk: challans, dock returns, the monthly report, raising a
recovery, the bill check, piece tags, plant licences) and `linen.uniform`; `support_staff` holds `linen.uniform`; `owner`
and `billing_manager` hold `linen.recovery.approve` (never their own recovery); `materials_head` holds
`linen.bill.approve` (a bill's excess over the accepted pieces).

**Housekeeping (E1.4, issue #721, decision 0072, built 2026-10-12, awaiting owner review).** Every bed released
into cleaning raises exactly one cleaning task on the task engine; the bed is free only when the clean is checked.
`housekeeping.view` (services_supervisor, duty_manager) opens the housekeeping board at `/housekeeping`;
`housekeeping.verify_terminal` is held by `services_supervisor` and `infection_control` — a terminal clean (isolation
bed, infection, death) is checked by the housekeeping supervisor or infection control. A routine clean may also be
checked by a holder of `ipd.beds.clean`.

**Housekeeping rounds (HK-1, issue #973, decision 0086).** Areas with a class and a door QR, scheduled rounds, a shift
rota, checklists with a scan and a photo as proof, Pass or Fail with a reason, and requests from the door QR without a
login. `services_supervisor` holds `housekeeping.setup.manage`, `housekeeping.rota.manage` and `housekeeping.confirm`;
the new role `infection_control` holds `housekeeping.confirm`, `housekeeping.verify_terminal`, `housekeeping.view` and
`tasks.view`.

**Housekeeping reports (HK-2, issue #974, decision 0086).** Floor stores and monthly consumables per floor, random
inspections of C and D areas, the contractor report (company names only, no money) and the daily shift report.
The floor supervisor (`services_supervisor`) keeps the floor's housekeeping store, so it holds `materials.stock.read`
and `materials.stock.receive` (the materials table above).

**Maintenance (E1.5, issue #722, decision 0072, built 2026-10-13, awaiting owner review).** Repair tickets for beds,
rooms, oxygen points and fixtures, worked on the task engine. A bed with a repair ticket stays blocked until the ticket
is closed, and only a nurse's confirmation closes it; a third fault on one item in 30 days flags it for replacement.
`maintenance.confirm` is held by `duty_manager` and the nurses (`ot_nurse`, `recovery_nurse`, `radiology_nurse`), and a
holder of `ipd.beds.clean` may confirm too; the new role `maintenance_staff` (engineering technicians) and
`biomedical_engineer` take the repairs. `maintenance.raise` is held by the front office, its supervisor, the duty manager,
the services supervisor, the nurses and the technicians; `maintenance.view` and `maintenance.manage` by the duty manager
and the services supervisor (the board at `/maintenance`); `maintenance.work` by the two technician roles.

**Transport (E1.6, issue #723, decision 0072, built 2026-10-13, awaiting owner review).** Porter and patient-movement
tasks on the task engine: a critical patient's move cannot start without a nurse or doctor escort recorded, an oxygen
move cannot start before the cylinder check, and the move is done only when the patient's wristband scanned at the
destination is the same admission's.
`transport.work` is held by `support_staff` (porters); `transport.manage` by `services_supervisor` and
`duty_manager`; `transport.request` by `front_office`, `duty_manager` and the nursing roles `ot_nurse`,
`recovery_nurse` and `radiology_nurse`. Ward nurses get `transport.request` when the nursing lane seeds their role.

**Diet and kitchen (E4.4, decision 0072, built 2026-10-13, awaiting owner review).** The ward diet sheet at `/diet/ward`,
the kitchen board at `/diet/kitchen` and the dietician's consult queue at `/diet/consults`. Two new roles: `dietician`
and `kitchen_staff`. `diet.order` (doctor, dietician) orders a diet; `diet.npo` (doctor, dietician) sets or lifts NPO —
a ward nurse may do that and nothing else once the nursing lane seeds her role; `diet.view` (doctor, dietician,
kitchen_staff) reads the sheet and the board; `diet.serve` (support_staff, dietician) taps a tray delivered or refused;
`diet.kitchen` (kitchen_staff, dietician) builds, prints and dispatches the meal lists; and `diet.manage` (dietician)
sets the meal rounds' cut-offs and works the consult queue. `diet.clinical.view` (doctor, dietician) shows the order
note, the NPO reason and who set them; without it (the kitchen) a reader sees the tray only. No diet screen shows money.

**Canteen (CN-1, issue #977, decision 0088, built 2026-10-26, awaiting owner review).** The counter till at
`/canteen/till`, the day close at `/canteen/close`, the setup at `/canteen/setup`, finance at `/canteen/finance`, and the
bed's QR page at `/canteen/bed` (no login). Two new roles: `canteen_cashier` and `canteen_manager`.
`canteen.sell` (canteen_cashier, canteen_manager) opens a till, sells, closes the day, confirms a bed's UPI order and asks
finance for a family meal; `canteen.manage` (canteen_manager) keeps the outlets, tills, menu, prices, cost centres,
free-meal rules, bed-class meals and bed QRs; `canteen.finance` (billing_manager) sets each staff category's meal rule,
issues meal cards, approves a till's variance, issues the caterer's rent invoice and reads the month and the payroll
deduction list (it also decides family meals on the approvals engine); `canteen.view` (all three) reads the day and the
menu. A staff member's own meal card QR needs no permission. No canteen screen shows a diagnosis.

**Emergency arrival (ER lane 1, issue #808, decision 0076, built 2026-10-15, awaiting owner review).** The ER desk at
`/er/desk` and the tracking board at `/er/board` (`?wall=1` for the wall screen). One new role: `er_nurse`, the
casualty nurse.
`er.arrival.register` is held by `front_office`, `front_office_supervisor`, `duty_manager` and `er_nurse`;
`er.board.view` by the same four and `doctor` and `medical_superintendent`.
`er.board.wall` (the wall screen only: initials or the alias, no UHID, no complaint, no police mark) is held by the same six and the kiosk `display` role.
`er.board.waiting` (the waiting-area TV only: a token and a stage word, no name, no clinical text) is held by the new `waiting_display` role and nothing else.
The first records an arrival (a known patient, a new named patient, or an unidentified patient with a real UHID and an
alias), a pre-alert, a brought-dead marker, and prints or reprints the ER band; the second reads the board. Linking an
unidentified patient to the true record files a `patient_merge` request and asks `patients.merge`, as the merge screen
does. No ER screen shows money.

**Emergency triage (ER lane 2, issue #809, decision 0076, built 2026-10-15, awaiting owner review).** The triage
screen at `/er/triage`: ESI v4 by its four questions, the level the person's choice, a reason for any down-triage,
vitals scored by NEWS2 / MEOWS / PEWS beside the level, the re-triage clock (a task when overdue, climbing after 15
minutes), ER bays from the bed registry and the ER doctor of record.
`er.triage` is held by `er_nurse` and `doctor`.

**Emergency care (ER lane 3, issue #810, decision 0076, built 2026-10-15, awaiting owner review).** The ER patient screen
at `/er/patient`: notes (a resident's note is a draft until a senior co-signs), STAT tests through the ordering door,
the ER store issue with patient labels and the dose record (a high-alert dose with a second person's PIN), procedures,
consent (emergency treatment without consent needs a second doctor), specialty calls to the unit on take, critical
results to the ER doctor of record, and "stabilised". No ER clinical screen shows money.
`er.care` is held by `doctor` and `er_nurse`.

**Emergency MLC (ER lane 4, issue #811, decision 0076, built 2026-10-15, awaiting owner review).** The MLC desk at
`/er/mlc`: the medico-legal case register (serial `MLC26-000123`), opened by the ER doctor or by rule at arrival (an
unidentified patient, a body brought dead, a patient the police bring); the police intimation due within 1 hour (a
task, then a climb) and the faculty countersign due within 24 hours (an obligation, still owed after a death); the
belongings list and the evidence chain of custody, each signed by two staff; corrections only as addenda (the record is
never edited or deleted). A body brought dead is marked deceased with the `brought_dead` death kind (no MCCD) and goes to
the mortuary register, released only on police clearance. The MLC never delays treatment.
`er.mlc` is held by `doctor`, `er_nurse`, `front_office`, `front_office_supervisor`, `duty_manager` and `medical_superintendent`.

**Emergency disposition (ER lane 5, issue #812, decision 0076, built 2026-10-15, awaiting owner review).** Every way out of
the ER: one disposition per episode decided by a doctor with a reason; discharge with the signed ER summary (diagnosis,
treatment, medicines, return-if signs in Hindi and English, follow-up); hand to a unit (the IPD admission with the ER gate
time and "stabilised" copied — the patient boards on the ER board until the bed is placed, and the ER test lines move to
the IP running bill); refer out with the referral note (never because the patient cannot pay); LAMA with the risks and a
signature or a witnessed refusal; left without being seen; absconded (security told, the police for an MLC); death with
the MCCD number, or an MLC already intimated to the police, the body to the mortuary register. Every exit frees the bay.
A patient waiting for a bed past 2 hours is a task for the bed manager and reaches the MS at 4 hours; a specialty refusing
the admission is recorded and the MS arbitrates.
`er.disposition` is held by `doctor`, `er_nurse`, `front_office`, `duty_manager` and `medical_superintendent`.

**Emergency bill (ER lane 6, issue #813, decision 0076, built 2026-10-15, awaiting owner review).** The ER bill desk at
`/er/bill`: the ER tariff's own lines (registration and physician fee once per visit; observation per started 6 hours
after the first 6), drugs at the batch MRP and every other line at the hospital tariff; no money asked or taken before the
ER doctor records "stabilised"; settle at departure, or dues against a signed undertaking with the invoice held (never
credit, 0013); ₹0 for PM-JAY, road-accident cashless (up to ₹1.5 lakh for 7 days), BNSS s.397 (sexual assault, acid
attack: nothing patient-payable, ever) and a mass-casualty event account, each leaving a claim for the TPA desk; at
admission every ER line rolls into the IP running bill. No ER clinical screen shows money.
`er.bill` is held by `front_office`, `front_office_supervisor`, `cashier`, `billing_manager` and `duty_manager`.

**Emergency codes (ER lane 7, issue #814, decision 0076, built 2026-10-15, awaiting owner review).** Code Blue and Code
Grey from any staff phone (anywhere in the hospital), the clinical activations (STEMI, stroke, trauma, sepsis, snakebite,
obstetric) on an ER patient: the roster's team is paged at once (the page names the code and the bay, never the patient),
the resus scribe taps the timeline (CPR, rhythm, shock, drug, airway, ROSC, death; a paper sheet back-filled and
flagged), the activation clocks run from the door (door-to-ECG 10 minutes, door-to-CT 25, door-to-needle 60, …), the team
leader ends the code with an outcome and records the debrief. Code Grey pages security with the place and drafts the
incident report.
`er.codes` is held by `doctor`, `er_nurse`, `ward_nurse`, `nursing_supervisor`, `front_office`, `front_office_supervisor`, `duty_manager`, `security_guard` and `medical_superintendent`.

**Emergency mass casualty (ER lane 8, issue #815, decision 0076, built 2026-10-15, awaiting owner review).** The medical
superintendent or the duty manager declares a Code Yellow, and the event's account opens with it: every patient tagged
to the event pays nothing at the point of care, and the charges post to the account at full tariff. Pre-made
unidentified packs (a real UHID each, alias `Unknown-MCI26-007`, the band printed ahead) let the desk register an arrival
by the pack number alone. Nurses and doctors tag each patient START (adult) or JumpSTART (child) — Red Immediate, Yellow
Delayed, Green Minor, Black Expectant — and a Black re-tag needs its reason. The duty manager opens overflow beds as
surge bays. The MCI board shows the counts by tag, packs ready, bays and surge bays left and hospital beds free; the head
count for the district authority carries counts only, never names. The stand-down returns every patient to the ESI flow.
`er.mci` is held by `doctor`, `er_nurse`, `front_office`, `front_office_supervisor`, `duty_manager` and `medical_superintendent`.

**ICU core (IC-1, issue #984, decision 0090, built 2026-10-27, awaiting owner review).** An ICU request from the ER, a
ward or OT carries a priority class (1–4) and triage scores (NEWS2 and qSOFA filled from the latest vitals); it asks the
`ipd_icu_admission` approval at once, and only the intensivist's "approve" grants it — a refusal or a hold with
monitoring needs a reason and is logged with the name. Monitors, ventilators and pumps (radiology's `device` resources)
are linked to the patient by scanning the device and the wristband; one of a kind per bed; device-days and line-days
are counted (no charge lines until the owner rules the money). One gateway per hall sends the central station's numbers
every 5 s (kept 72 h in daily partitions, one per minute with the record); the station greys and charting turns manual
after 5 minutes of silence. The hourly chart is pre-filled from the devices and is the record only when a nurse signs it;
corrections keep the original. A life-threatening alarm climbs bed nurse → station → duty doctor → intensivist until
someone acknowledges it; HMIS never silences a device. Doctor-set limits last 24 hours. Bundles fall due per bed; a
missed one shows to the in-charge. The family page shows the day's update in words, never a number.
`icu.view` is held by `doctor`, `ward_nurse`, `nursing_supervisor` and the new roles `intensivist` and `icu_incharge`; `icu.request` by `doctor` and `intensivist`; `icu.care` by `ward_nurse`, `nursing_supervisor`, `intensivist` and `icu_incharge`; `icu.decide` by `intensivist` alone; `icu.manage` by `icu_incharge` alone.

**Copilot halt switch and spend cap (plan E0.3/E0.5, decision 0064, built 2026-10-11, awaiting owner review).**
`copilot.halt.set` (owner, medical_superintendent, quality_manager) pauses the copilot by scope — read, act,
draft or global;
`copilot.halt.clear` (owner, medical_superintendent, quality_manager) clears read, act and draft (owner ruling
2026-10-15, #581); and
`copilot.halt.clear_global` is held by `owner` alone. Each halt and clear is an audit event naming who.
When the day's estimated AI spend reaches ₹5,000 (`COPILOT_DAILY_CAP_INR`), the copilot answers from its
phrasebook only until midnight IST and the health page says so. At 80 % of the cap every `owner` gets one bell
notice for that IST day (#583).

**IPD beds (E1.1, decision 0072, built 2026-10-12, awaiting owner review).** The capacity board at
`/ipd/beds` and the bed acts behind it. `ipd.beds.view` (front_office, front_office_supervisor,
duty_manager, medical_superintendent, owner, admin) reads the board; `ipd.beds.manage` (front_office,
front_office_supervisor, duty_manager) reserves, assigns, blocks, unblocks and releases incumbent beds;
`ipd.beds.clean` (front_office_supervisor, duty_manager) marks a cleaned bed ready until housekeeping
lands; and `ipd.beds.overflow` is held by `duty_manager` alone — an overflow bed needs the duty manager.

**IPD admission (E1.2, decision 0072, built 2026-10-12, awaiting owner review).** The Admit sheet at
`/ipd/admit` and the admission acts behind it. `ipd.admit.request` (front_office, front_office_supervisor,
duty_manager, doctor) raises an admission request and marks an emergency patient stabilised — a doctor's answer
carries no money; `ipd.admit` (front_office, front_office_supervisor, duty_manager) plans payer and deposit, takes
the deposit, admits, cancels, runs the emergency lane and the downtime back-fill; `ipd.payer.manage`
(front_office, front_office_supervisor, duty_manager, billing_manager) keeps the manual authorisation record; and
`ipd.band.print` (front_office, front_office_supervisor, duty_manager) prints and reprints the wristband.

**Attendant and visitor passes (E1.3, decision 0072, built 2026-10-12, awaiting owner review).** The Passes panel at
`/ipd/passes` and the scan screen at `/passes/scan`. `passes.issue` (front_office, front_office_supervisor,
duty_manager) issues the passes a bed class allows, visitor passes in visiting hours and reissues a lost pass;
`passes.scan` (security_guard, duty_manager) scans a pass at a ward door; `passes.pause` (doctor, medical_superintendent,
duty_manager) stops visitors for a patient and lifts the ban; and `passes.manage` (front_office_supervisor,
medical_superintendent, duty_manager) pauses every pass and records police custody.

**IPD running bill (E2.1, decision 0072, built 2026-10-13, awaiting owner review).** The interim bill at
`/ipd/admissions/:id/bill` and the nightly rent, nursing and RMO posting behind it. `ipd.bill.view` (front_office,
front_office_supervisor, duty_manager, cashier, billing_manager, owner) reads an admission's interim bill — no doctor
role holds it, a doctor's screen shows no money; and `ipd.charges.reverse` is held by `billing_manager` alone — a wrong
charge is answered by a reversal line, never an edit.

**IPD payer split (E2.2, decision 0072, built 2026-10-13, awaiting owner review).** Each line of the interim bill is
payer- or patient-payable from the manual authorisation record. `ipd.payer.terms` is held by `billing_manager` alone —
the letter's money terms (room-rent cap, co-pay) and the non-payables list are the TPA desk's in billing; the status and
pre-auth number stay with `ipd.payer.manage`.

**IPD transfer (E3.1, decision 0072, built 2026-10-13, awaiting owner review).** The Transfer panel in the Beds board
drawer and the receiving ward's handover list at `/ipd/handovers`. `ipd.transfer.start` and `ipd.transfer.accept` are
held by `duty_manager`, `ward_nurse` and `nursing_supervisor` — the sender starts a transfer with its SBAR handover,
the receiving nurse accepts it, and the sender may never accept their own. A class change in place rides `ipd.admit`.

**IPD bill desk (E2.3, decision 0072, built 2026-10-13, awaiting owner review).** `ipd.billdesk.view` is held by `cashier`,
`billing_manager`, `front_office_supervisor`, `duty_manager` and `owner` — the exceptions-only bill desk and its deposit
card; no doctor role holds it. The deposit ladder tells the desk at 75 % and management at 90 % and never refuses care.

**IPD discharge (E3.2, decision 0072, built 2026-10-13, awaiting owner review).** The Discharge desk at `/ipd/discharge`:
fit declared → every department confirms → summary signed → final bill settled → gate pass → scan at the exit.
`ipd.discharge.declare` is the doctor's (fit, summary, death) and never touches money; `ipd.discharge.bill` is held by
the cashier and the billing manager alone; `ipd.gate.scan` by the front office and the duty manager until a security
role is seeded. Nobody is detained for dues: an unpaid balance goes to the billing manager's approval and the dues list.

**IPD family link (E3.3, decision 0072, built 2026-10-13, awaiting owner review).** `ipd.family.issue` is held by
`front_office`, `front_office_supervisor` and `duty_manager` — the ward desk issues the attendant's link (an OTP to the
registered phone only) and works the family's callback requests; `ipd.condition.set` is held by `doctor` — the condition
word the family sees is set by the treating team, never by a model. Off for sealed and medico-legal admissions.

**IPD nursing (E4.1, decision 0072, built 2026-10-13, awaiting owner review).** Three ward nursing roles are seeded:
`ward_nurse`, `nursing_supervisor` and `nursing_superintendent`. `ipd.nursing.view` (the nurse station at `/ipd/ward`,
my shift at `/ipd/my-shift`, the nursing chart) is held by the three nursing roles, `doctor` and `duty_manager`;
`ipd.vitals.record` (vitals, intake/output, notes) by `ward_nurse`, `nursing_supervisor` and `doctor`;
`ipd.assessment.record` and `ipd.handover.shift` by `ward_nurse` and `nursing_supervisor`; `ipd.ews.respond` (acknowledge
an early-warning alert) by `doctor`, `nursing_supervisor` and `nursing_superintendent`. The ward nurse and the supervisor
also mark beds clean, start and accept transfers, confirm the ward at discharge, raise and confirm repairs and ask for a
porter; the supervisor and the superintendent work the family's callback requests (`ipd.family.issue`). No nursing role
holds `ipd.condition.set` — the condition word is the doctor's. NEWS2 5+ or any single 3 (MEOWS and PEWS by their own
charts) tells the duty doctor once per breach, and again only when the score gets a band worse.

**Ward nurses (WM-1 #982, decision 0089, built 2026-10-26, awaiting owner review).** Two roles are seeded:
`ward_incharge` (the shift's charge nurse, held beside `ward_nurse`) and `student_nurse`. `ipd.nursing.assign` (publish the shift's
bed-to-nurse assignment, reassign a bed, the ward cockpit) is held by `ward_incharge`, `nursing_supervisor` and
`nursing_superintendent`; `ipd.nursing.float` (the float pool and moving a nurse to another ward for a shift) by
`nursing_supervisor` and `nursing_superintendent`. `ward_incharge` also holds `ipd.nursing.view` and `ipd.beds.view`;
`student_nurse` holds `ipd.nursing.view`, `ipd.vitals.record` and `ipd.beds.view` and is never a bed's only nurse. Every
occupied bed has one registered nurse on the published map; a nurse hands her own beds over before she ends her duty.
The ratio (patients per nurse, by unit, day and night; a ventilated patient needs her own nurse) is checked against a
configurable table and a breach tells the supervisor once a shift. It never blocks an admission.

**Ward safety, stock and quality (WM-2 #983, decisions 0089 and 0091, built 2026-10-27, awaiting owner review).**
`ipd.restraint.order` (order a restraint and review it; the order lapses 24 hours after the doctor's last sign) is held by
`doctor`. `ipd.ward_stock.use` (record a ward-stock item on a patient: used, issued for the patient, wasted with a
reason, or refused unopened; the charge follows 0089 and 0091) is held by `ward_nurse` and `nursing_supervisor`.
`ipd.ward.quality` (the ward's monthly quality read and the restraint register) is held by `ward_incharge`,
`nursing_supervisor` and `nursing_superintendent`. The ward's par top-up is a materials indent and needs
`materials.stock.receive`, which the materials table grants to `ward_incharge`. One role is seeded: `agency_nurse` (held beside `ward_nurse`, with
`ipd.nursing.view`), who never takes the narcotic keys and never counts or signs a narcotic count. The safety round,
care checks, restraint checks, lines and the crash-cart check ride `ipd.assessment.record`; the crash-cart register and
wastage waivers ride `ipd.nursing.assign`. A student never gives a high-alert or narcotic dose without a registered
nurse's PIN. `ipd.nursing.registration.verify` (record a nurse's council registration as verified, valid to a date) is
held by `nursing_superintendent`: an agency nurse witnesses a second check only while hers is in date.

**IPD rounds (E4.2, decision 0072, built 2026-10-13, awaiting owner review).** `ipd.round.sign` and `ipd.order.place` are
held by `doctor` — the Rounds list at `/ipd/rounds` (own, unit and consulted patients, boarded ones marked with their
ward), the round page (sign a S/O/A/P round; a resident's round waits for the consultant's co-sign), cross-consults, and
inpatient orders: drugs from the formulary (an antibiotic needs a stop date), lab and imaging through the ordering door.
A consultant's bedside round is the day's visit; a remote review is not. No money on any of it.

**IPD eMAR (E4.3, decision 0072, built 2026-10-13, awaiting owner review).** `ipd.emar.view` is held by `doctor`,
`ward_nurse`, `nursing_supervisor`, `nursing_superintendent`, `pharmacy` and `pharmacy_incharge`; `ipd.emar.give` by
`ward_nurse` and `nursing_supervisor`; `ipd.emar.verify` and `ipd.emar.issue` by `pharmacy` and `pharmacy_incharge`. The
pharmacist verifies each inpatient drug order (allergy, interaction, dose, duplicate) at `/ipd/pharmacy` and issues it to
the ward with a patient label per unit or strip; the nurse gives at the bedside on `/ipd/my-shift` only after scanning the
wristband (or a reasoned override, counted per nurse and ward) and the label; a high-alert drug needs a second nurse's PIN;
the ward MAR chart is `/ipd/mar`. The ward nurses and supervisors also hold `ipd.band.print` (reprint an unreadable
wristband) and `pharmacy.incidents.record` (a dose given in error is a medication incident). No money on any of it.

**My duties, covers and swaps (20-U U5c/U6).** `/roster/my-duties` is a resident's phone: today, the
rest of the week, and on every duty still ahead *"I can't do this"* — which lists who could take it
without breaking a rule and, for everybody else, why not (*unavailable*, never the kind of leave). A
reader may ask for cover of THEIR OWN duty and answer when they are the one asked (the act
`request_cover`, carried by `roster.read`, which every doctor already holds); asking about somebody
else's duty stays `roster.periods.manage`. **The duty stays theirs until it is approved**: approval
is the act `approve_swap` — `roster.periods.publish` at the department, or a delegation of
`approve_swap`; a delegation scoped to ONE unit lets its head approve that unit's swaps, and a
change across two units needs the department (the HOD). The people in a request never approve it,
the validator re-runs over both people at approval and refuses a must-fix rule by name, and an
approved change is an amendment of the published month. `duty_manager` gains `roster.read`: any
reader of the who-is-on board may flag a wrong name on duty in one line (*"this is wrong"*), and the
flag stays on the board's holes card — the duty manager's to read — until somebody who can fix the
roster marks it dealt with. Paging the duty manager is not wired yet (it needs a kernel notify
template).

**The approvals spine (owner ruling R1,
2026-09-20).** `owner` gains `approvals.requests.read` and `approvals.requests.decide`. The role
held `approvals.types.manage` — the authority to define what an approval IS — and neither of the two
strings that let a person answer one, so the owner opened `/approvals` and found the screen telling
him he could not decide. The sharpest form of the defect is that THREE registered types name
**`owner`** as their `approverRole` — `ot_deposit_exception`, `tariff_revision` and
`materials_vendor_bank_change` — which made them approvals that by construction only the owner may
grant and that the owner's role could not open or even list. A day-care operation could be postponed
on a deposit waiver nobody was able to give, and a vendor's bank account could not be re-checked by
the one person the model appoints to re-check it. Ruling R3 of the
same day also makes `owner` the last rung of every money type's escalation ladder, and a last rung
that cannot read the request is not a rung. This NARROWS the 2026-08-26 minimum-necessary ruling:
an approval carries its subject's name, so deciding one means reading one. `patients.read` is still
withheld — the approval carries its own subject, and the right to decide about one patient is not
the right to browse the register.

**`materials_head` gains the same pair, for the same reason and without a ruling**: it is the
`approverRole` on `materials_near_expiry_acceptance` and held neither string, so that type was
unanswerable by anybody. Naming a role as a type's `approverRole` IS the grant of that decision; the
pair only makes it reachable. Together the two grants close FOUR types that no holder of any role
could answer — `materials_vendor_bank_change`, `ot_deposit_exception` and `tariff_revision`, all
three routed to `owner`, plus the near-expiry acceptance routed here.
`test/seed-roles.test.ts` now carries the invariant, so a future type that names a role which cannot
answer it fails the suite instead of shipping a queue nobody can open.

**Two approval types, registered by `seed:ot` in the deploy path.** `ot_definition_publish`
(approver `medical_superintendent`, 1,440-minute SLA) gates publishing any of the four governed
definitions — the engine's own requester-vs-approver segregation then forces two distinct humans, and
this deployment has them. `ot_deposit_exception` (approver **`owner`**, 120 minutes) is the ONLY
path by which a deposit shortfall reaches a satisfied gate: the money rule is the owner's, not the
superintendent's, and the person who waives a deposit must not be the person under pressure to fill
the list.


### The four screens, and where the cockpit lives

`/ot/list` (the day's list, with each case's gate chips and a link into its cockpit), `/ot/book`
(book a case, then hold the deposit against the encounter the booking created), `/ot/recovery` (the
bay board, PACU scores, escort verification, discharge and the bill) and `/ot/cockpit/:caseId` (the
one case, holding to wheel-out). **Three appear in the menu and four exist**: there is no such thing
as "the cockpit" without a case to open it on, so it is reached from the list, which is where a
nurse actually is when they need it. `otManifest.menu` declares the same three and
`apps/core/test/nav-parity.test.ts` fails if the two tables ever disagree.

Every hard gate is the SERVER's. The cockpit renders all seven clock buttons live rather than
greying out the ones it believes are not next — a client's idea of "next" is a second copy of the
state machine, and in a theatre the copy that is wrong is the one on the screen the nurse is looking
at. Press the wrong one and the engine refuses it with a sentence. No screen sends a timestamp:
DD8's five clocks are stamped by the server and the `0035` trigger makes them unrewritable.

**A confidential patient's legal name never reaches the theatre list or the recovery board.** Both
DTOs carry `patientDisplay`, which is `displayName(patient, canSeeConfidential)`'s answer for the
actor who asked — the alias for the theatre, the legal name for the two people holding
`patients.confidential.read`. A theatre list is printed and pinned to a wall and a recovery board
faces the corridor, which is what §14 is about.

### Go-live runbook — the mini-OT (executed at deploy, not at build)

Plan 15 is code-complete and **not deployed**; production is at 34 migrations and has never left
`commissioning`. When the owner names a SHA, these run in this order:

1. **`pnpm db:migrate`** — applies **three** migrations, all additive:
   · `0035_mute_vision.sql` — twelve new tables, their indexes and FKs, and the
     `ot_forbid_timestamp_rewrite` trigger.
   · `0036_ot_timestamp_delete_guard.sql` — re-creates that trigger as `BEFORE UPDATE OR DELETE`,
     so a delete-then-reinsert cannot rewrite the five clinical clocks (close review M5).
   · `0037_ot_incident_kinds.sql` — widens `ot_incidents_kind_ck` with `dose_log` and `absconded`.
   No `DROP TABLE`, no `DELETE`, no data migration — verified by grep at close, and worth reading
   before you apply them.
2. **`pnpm seed:roles`** — creates the six new roles with their grants and **no holders**, and adds
   `ot.definitions.*` to `medical_superintendent` and `ot.bill.compose` to `billing_manager`.
3. **`pnpm seed:ot`** — idempotently creates `OT-1` (theatre), `RB-1`/`RB-2` (kernel `bed` rows of
   the day-care recovery class), the `OT-CONSIGN` consignment store, the two approval types, and
   DRAFTS the four governed definitions. It does **not** publish them: publishing is a governance
   act, below.
4. **Create the `daycare_package` tariff services** — one per procedure class the unit will actually
   operate on (DD6/F8). A case whose class has no such service is refused `bill_not_composable` at
   discharge, which is the right failure but a late one; create them before the first booking.
5. **Publish the four definitions through the MS.** Each draft goes
   `request-publish → approved by `medical_superintendent` → published`, and the approvals engine's
   requester-vs-approver segregation forces two DISTINCT humans. **This deployment has one full
   admin.** Spike Q3 measured it: a second human — a named MS account distinct from whoever drafts —
   must exist before this step, or the publish cannot complete and no case can be booked. It is not
   a check you can wave through; it is the engine refusing.
6. **Activate the two Class-A workflow definitions** (the day-care case and the recovery stay)
   through the same drafter/approver/activator separation the OPD runbook already describes.
7. **Assign holders to the six roles.** Until somebody holds `daycare_coordinator`, the OT links are
   invisible to every user — the `pharmacy`/`storekeeper` precedent, working as ruled.

**Consignment agreements are Plan 14's precondition, not this one's.** A vendor without one is
refused at the materials GRN gate, which is where that rule lives and where it belongs; the OT
neither re-checks it nor can it be satisfied from here.

**Downtime is hospital-scoped.** A backfilled case is entered through
`POST /ot/cockpit/:caseId/backfill`, which walks the real transition matrix as the `system` actor
and carries the human's identity on a `late_entry.flagged` event — so an out-of-order downtime
record is refused by the state machine rather than by a private check, and every backfilled phase is
visibly a backfill. The transition is made as `system` because `in_holding → signed_in` admits only
an anaesthetist and the person typing a downtime record at 09:00 is usually the in-charge; the ROLE
check is the only thing `system` skips, so the ORDER check still bites.

**The conversion boundary (E-11).** A day-care case that becomes an inpatient stay hands over at
`converted_at`: consumptions at or before that instant are billed on the day-care invoice, and later
ones go to a `handoff_unbilled` report line for the incumbent IPD to bill. The boundary is INCLUSIVE
at the instant itself. Billing cannot enforce this — it has no idea a conversion happened — so the
OT composer filters, and `A30` is the test that says so.

## Worker process (Plan 08.5)

A second Node process, `apps/core/src/worker.ts`, boots a providers-only Nest application context
(`WorkerModule` — no controllers, no `RealtimeModule`, so it structurally cannot open `/ws` or run
the realtime tail; that stays the API process's, Global Constraint 2) from the SAME build as the
API, with its own DB pool. It runs six sweeps on an advisory-lock interval loop — never pg-boss,
never a second scheduler (D2): each tick, one checked-out client takes
`pg_try_advisory_lock(hashtext('job:<name>'))`; the loser skips the tick silently, so running more
than one worker process is safe by construction. The lock is noise-reduction only — correctness
never rests on it (D3): every sweep below is already idempotent and multi-process-safe on its own
claim (a conditional `UPDATE … RETURNING`, or `INSERT … ON CONFLICT DO NOTHING`).

**Start it:** `pnpm --filter @hmis/core start:worker` (mirrors `start:dev` — same `loadConfig()`,
same `.env`, no new environment variable is ever required). Dev compose is unchanged; a
production compose service, restart policy and heartbeat alerting are Plan 11's.

**The jobs and their cadences.** This section used to carry the whole list, headed *"the six jobs"*.
`registerAllJobs` now registers **sixteen**, and the list here was a SECOND COPY of a census that
already exists in code — which is exactly how it came to say six. It is not maintained here any
more. The authoritative census is **`THE_SIXTEEN` in `apps/core/src/kernel/worker/scheduler.test.ts`**,
which is a test rather than prose, so it cannot drift without going red. `registerAllJobs` in
`kernel/worker/jobs.ts` is the registration itself, and every configurable interval defaults in the
config schema.

> **REGISTERING A JOB COSTS FIVE FILES, TWO OF THEM EDITED TWICE.** Four consecutive plans each
> discovered this as a red test, because the in-repo comments said "four places". The bill is
> `kernel/worker/jobs.ts` (the registration) · `kernel/worker/jobs.test.ts` (the count) ·
> `kernel/worker/scheduler.test.ts` (`THE_SIXTEEN` **and** its spy list) ·
> `test/alerts-parity.test.ts` (the sorted names **and** a separate `toHaveLength`) ·
> `docker/prod/prometheus/alerts.yml` (the `job=~` leg and the `absent()` chain) — plus
> `test/worker-runtime.e2e.test.ts`, which pins the runtime census. Read this before you write the
> job, not after the suite goes red.

Cadences come in two kinds: INTERVAL jobs, each with its own `WORKER_*_INTERVAL_MS` key, and DAILY
jobs pinned to an IST instant as a code constant rather than a knob. The daily jobs share one ticker, `WORKER_DAILY_TICK_MS` (default 30 000 ms): each tick it
checks whether `now` is past today's IST instant AND the job's heartbeat has no `last_ok_at` yet
on this IST day — the heartbeat doubles as the daily-run memory, so a failed daily run retries on
the next tick until it succeeds, and a successful one does not re-fire until tomorrow.

**Heartbeats.** `scheduler_heartbeats(job PK, last_started_at, last_ok_at, last_error,
last_duration_ms)` is upserted on every tick that WINS the lock — never a per-tick event (that
would flood the log). `GET /health` reads it and reports a `worker` field:

| `worker` | Meaning | `status` |
|---|---|---|
| `not_running` | zero heartbeat rows — no worker has ever ticked against this database | `ok` |
| `ok` | the freshest `last_started_at` is within `WORKER_STALE_AFTER_MS` (default 60 000 ms) | `ok` |
| `stale` | older than that | `degraded` |

The worker is never reported `down` — it is never load-bearing for a human flow (Global
Constraint 1), so its absence degrades a diagnostic; it never fails one.

**When the worker is down, nothing blocks.** Every sweep is a pure catch-up read over rows that
already carry their own due-ness (a due timer, an unresolved event past the dispatcher's cursor,
an appointment past its service date): with the worker not running, timers, escalations and
deliveries simply ACCUMULATE, and every one of them drains on restart — no request a human is
waiting on depends on the worker having ticked at all. This is proved, not asserted:
`apps/core/test/worker-runtime.e2e.test.ts`'s drain leg builds a backlog with the worker never
having run, then drives the sweeps directly and shows the backlog resolves and a second pass over
the same instant fires nothing further.

**The alerts bell** (`apps/web/src/components/alerts-bell.tsx`) is the runtime loop's first
human-facing surface: it polls `GET /alerts` (`refetchInterval: 15_000`) and treats a WebSocket
frame on `alerts:<userId>` as an invalidate hint only — the frame carries no title and no patient
identity (§14), so nothing is ever rendered from the frame itself, only from the poll it triggers.

## Operating modes and the downtime protocol (Plan 11c)

A hospital is never simply "up". It is being commissioned, or ramping, or running, or limping, or
writing on paper — and everybody on the floor needs to know which, because the right thing to do at
a registration desk is a different thing in each. Plan 11c makes that state **a declared fact with
a name, an author, a timestamp and a note**, rather than something each person infers from whether
their own screen is loading.

### The five modes

| mode | what it means | who declares it |
|---|---|---|
| `commissioning` | Not a running hospital yet. **This is what an empty ledger reads as**, so a freshly migrated deployment is in it by construction — nobody has to remember to set it. | nobody — it is the initial state and can never be a transition *target* |
| `ramp` | Live, but deliberately limited: one department, a capped list, staff shadowing paper. | duty manager |
| `normal` | Running. | duty manager |
| `degraded` | Partly working — one interface down, one module unreliable — and staff must know which. **A note is mandatory.** | duty manager |
| `downtime` | The screens are not to be trusted; the hospital is on paper. **A note is mandatory.** | duty manager |

The mode is an **append-only ledger** (`operating_mode_changes`), not a row somebody updates. The
current mode is the row with the highest `seq` — so the history comes free, cannot be edited away,
and is what an incident review reads back. `GET /ops/mode` is authenticated-only (every screen's
banner reads it); changing it needs the `ops.mode.set` permission at hospital scope.

### Leaving `commissioning` IS the go-live gate (D3)

`commissioning` is not left by asserting that things are fine. The only way out is through a
**persisted, all-green configuration validation report no older than 24 hours**:

1. `pnpm validate:config` on the box, or `POST /ops/config-validation` from the mode desk. Both
   call the same function — a runbook step and a button that disagreed about what "validated"
   means would be worse than having only one.
2. Read the per-scope lines. The run returns `200` with `ok: false` when the *configuration* is
   bad: the run succeeded, the configuration did not, and the errors are the response.
3. Fix what is red, re-run until `ok: true`, then declare `ramp` or `normal`.

A refusal names *why*: `no_report` (never run), `stale_report` (older than 24h), or
`report_not_ok` (the latest run was red). The gate rides **every** exit from `commissioning`, not
only the exits to `ramp`/`normal` — otherwise `commissioning → downtime → normal` would be a
two-step way around it.

### Declaring and recovering

- **Declare**: the mode desk at `/ops/mode`, or `POST /ops/mode` with
  `{ "to": "...", "note": "..." }`. Entering `degraded` or `downtime` **without a note is refused**
  (`mode_note_required`); the note is what the banner shows every user on every screen, and what
  the incident review reads.
- **Recover**: declare the mode you are actually in — usually `degraded` first, then `normal` when
  the last interface is back. There is no "undo": recovery is another appended row, with its own
  note. A no-op transition (`downtime → downtime`) is refused, so re-declaring cannot quietly
  re-alert everybody.
- **What the owner receives**: a mode change raises an alert through the shipped alerts fabric
  (`ops.mode_changed` → `kernel.alerts`), so every holder of the `owner` role gets an in-app alert
  and the bell lights up. It is idempotent on redelivery — one alert per holder per change, however
  many times the event is delivered. Mode alerts carry **mode words and the note only**; no patient
  identity, ever (GC6).
- **`ops.mode.set` is duty-manager authority, and NOTHING GRANTS IT UNTIL YOU RUN `pnpm seed:ops`.**

  > **CORRECTED 2026-08-23.** This paragraph used to read *"the seeded `admin` role holds every
  > manifest permission in dev"*. **That was false, and it was the dangerous kind of false**, because
  > it told the operator a grant had already happened. `scripts/seed-admin.ts` installs
  > `authManifest` ALONE, so it grants six `auth.*` strings and nothing else — and it returns early
  > on any deployment that already has an admin user, so on a live box it grants nothing at all.
  > `syncPermissions` mirrors permission NAMES into `permissions` at boot; it is a catalog and it
  > authorises no one. Found by Plan 11c's discovery review (gate report MAJOR 4): every `/ops` route
  > would have answered **403 to every user**, with the mode desk and downtime-kit links leading to
  > screens whose every action is refused — the emergency path, unreachable.

  **The go-live step, and it is idempotent so it belongs in the re-deploy path forever:**

  ```sh
  # 1. roles + grants only — safe to run any time, changes nothing on a second run
  pnpm --filter @hmis/core seed:ops

  # 2. appoint the actual humans (comma-separated usernames), and say who is woken at 03:00
  OPS_DUTY_MANAGERS=asha,ravi OPS_OWNERS=ankit pnpm --filter @hmis/core seed:ops
  ```

  It creates the `duty_manager` and `owner` roles if absent, grants all three `ops.*` permissions to
  `duty_manager` (and to `admin` if that role exists), assigns any usernames you name, and **prints a
  readiness verdict as its last line**. A username that does not exist is a hard error with exit 1,
  never a silent skip — believing you appointed a duty manager when you did not is the failure this
  guards.

  Two states it will refuse to call READY, both of which look like a working system until the night
  they matter: **no `duty_manager` holder** means nobody can declare downtime or print a kit, and
  **no `owner` holder** means a downtime declaration raises an alert for nobody, because the fan-out
  is `usersHoldingRole(owner)`.

  `owner` is granted no `ops.*` permission deliberately — map 1's rule is that the owner is *alerted*
  and never *required to act*, and receiving an alert needs no permission. **Do not run a hospital in
  which everybody can declare downtime.**

### The downtime protocol, and the kit

When the screens go dark the hospital does not stop; it writes on paper. The kit is what makes that
paper **reconcilable afterwards** rather than a stack of anonymous sheets.

1. **Generate** — `/ops/downtime-kit`, or `POST /ops/downtime-kits`, with a count per form kind
   (`registration`, `consultation`, `receipt`). Needs `ops.downtime.generate`. Each kind draws a
   **reserved, disjoint serial range** from its own counter under a row lock, so two people
   generating at the same moment can never be handed overlapping paper.
2. **Print** — `GET /ops/downtime-kits/:id` renders one entry per SHEET, each carrying a **signed
   QR** (`dtk1.<kitId>.<formKind>.<serial>.<hmac>`). Print it, on paper, **before** you need it.
   The screen replaces itself with the print surface (`.print-doc`), so what comes out of the
   printer is the form and nothing else.
3. **Seal** — put the printed kit in the drawer at each desk it serves, sealed, with the kit id
   written on the outside. A kit generated during an outage is a kit generated on a system that is
   down; that is the whole reason step 2 says *before*.
4. **Use** — during downtime each desk writes on the next sheet in its own kit. The serial on the
   sheet is a reconciliation key; it is not an invoice number and never becomes one.
5. **Recover and reconcile** — when the system is back, backfill each used sheet through the normal
   lane (registration, consultation, billing). Billing allocates a **real** invoice number from
   `document_series` at that moment. Scan or type the QR: a serial somebody invented, or wrote on
   the wrong form kind, **fails verification** rather than merely looking plausible. Then account
   for the unused blanks — the ranges are enumerable, so "which sheets exist, which were used,
   which are still blank" is a question with an answer.

**Why the kit does not draw from billing's `document_series`**: a `document_series` number is a
GST-consecutive document number. If a kit drew from it, every unused blank left in a drawer would
have consumed a number that no document will ever carry, and the consecutiveness the series exists
to guarantee would be broken by stationery.

### Interfaces and the heartbeat registry

Registered interfaces (`ops.interface.manage`) send heartbeats; a sweep job downs any that has gone
stale past its own `stale_after_ms` and appends `interface.down`, and the next heartbeat restores it
with `interface.restored`. An interface that has **never** sent a heartbeat stays `unknown` and is
never "downed" — a thing that has not started is a different fact from a thing that has stopped, and
conflating them is how a monitoring stack teaches people to ignore it. `degraded` mode plus the
interface list is how the floor finds out which half is broken.

## Deployment (Plan 11a)

Stage 1 (spec v4.7 §1, roadmap "Deployment topology"): ONE Hetzner cloud box, no standby, running
`hmis-prod` — its own Compose project, Postgres container, volumes and port range — BESIDE the
dev/build stack on the same host (owner ruling 2). Stage 2 adds a live pilot beside the incumbent
and moves toward hybrid (Plan 11b); stage 3 is fully on-prem. **Nothing here is provider-specific**
(D4/GC1): Compose + Caddy + Postgres + pgBackRest stand up on any capable metal, and the two
externals this plan touches are protocol-shaped — a backup destination speaking S3, and DNS
pointing a hostname at a box — so racking this on-prem tomorrow RE-POINTS a handful of values; it
rewrites nothing.

### Deploy sequence

`docker/prod/deploy.sh` is idempotent — run it to bring `hmis-prod` up from nothing or to
re-converge a running stack; re-running it over a live stack is the normal case (measured: it
recreates a container only when that container's OWN definition changed — a config-only edit to,
say, `alerts.yml` recreates nothing; see **Monitoring** below for how such an edit takes effect).

0. **Pre-flight** — refuses unless `/opt/hmis-prod` exists, `.env` and `.env.r2` are present and
   `chmod 600`, and 80/443 are free or already held by this stack's own Caddy.
1. **Build** the server, web and db images FROM THE CHECKOUT (never from `/opt/hmis-prod`).
2. **Copy configs** into `/opt/hmis-prod` (compose file, Caddyfile, pgBackRest config, the restore
   drill, the Prometheus/Grafana/postgres-exporter trees) and derive the backup credentials.
3. **`db` up**, waited on its own `pg_isready` healthcheck.
4. **pgBackRest**: stanza created, archiving CHECKED end to end (a forced WAL switch that has to
   actually land in the repository — D8).
5. **Migrations** from inside the image, then **cursor seeding** (D10): every production
   consumer (`kernel.alerts`, `kernel.notify`) is seeded at `max(seq)` so a first boot against a
   database that already carries history does not replay it through the dispatcher. Idempotent —
   it stays in the re-deploy path forever, and never lowers a cursor a live dispatch cycle has
   already moved past. **Then CONFIGURATION SEEDING and the CONFIGURATION GATE (Plan 11g / DD2):**
   `seed:ops`, `seed:opd`, `seed:billing`, `seed:tariff` and `seed:roles` — all five
   non-destructive on re-run, so a corrected money or tax value is never overwritten — followed by
   `check:config-present`, which **fails the deploy** if a row the modules throw without is
   missing. Until 11g this step ran the cursor seed and nothing else, and production was deployed
   with `billing_config` empty: every invoice threw, the nightly close failed for a day, and a
   doctor could not start a consultation. `seed:roles` is run for its GRANTS but its readiness
   VERDICT is deliberately not the deploy's exit status — that verdict is about who holds which
   role, which no deploy can repair. `seed:admin` is **not** here: it mints the bootstrap
   administrator and is an owner step.
6. **`api`, `worker`, `caddy` and the monitoring stack up** in one whole-project `compose up -d`;
   Caddy's edge config is then explicitly RELOADED (its directory-mounted Caddyfile does not
   itself trigger a container recreate on a content-only change).
7. **Cron installed**: the nightly full backup and the weekly restore drill (below).
8. **The EDGE gate, both halves** (Plan 11g / DD1): **`/api/health` verified GREEN through
   Caddy, over HTTPS, on the real hostname AND its body verified to be JSON**, plus a screen
   path (`/admin/users`) verified to serve the SPA document. The API lives under `/api/*`;
   a bare `https://<site>/health` now returns the SPA with HTTP 200 and proves nothing.

**AFTER ANY DEPLOY THAT MOVED THE API PATH SPACE — AND PLAN 11g DID — HARD-RELOAD EVERY OPEN
BROWSER TAB** (Ctrl+Shift+R). A tab still holding a pre-11g bundle requests the bare paths, gets
the SPA's `index.html` where it expects JSON, and fails with an unrecognised parse error rather
than a refusal any screen knows how to render. Nothing is lost and nothing is double-posted — the
API never sees those requests — but a cashier mid-shift, or the waiting-room display board left on
`/opd/display` overnight, will show unexplained failures until somebody reloads. `deploy.sh` prints
this reminder as its last line.

First bring-up, in order: create `/opt/hmis-prod` (`mkdir -p /opt/hmis-prod && chmod 700
/opt/hmis-prod`) → copy `docker/prod/.env.prod.example` to `/opt/hmis-prod/.env` and fill the
database password → run the **SECRET_KEY ceremony** below → put R2 credentials at
`/opt/hmis-prod/.env.r2` (procedure below) → `docker/prod/deploy.sh`, which prints
`hmis-prod is up: https://<hostname>` on success.

### The `SECRET_KEY` ceremony and escrow (D11)

- Generated **on the box**, never in git: `openssl rand -hex 32`, pasted after `SECRET_KEY=` in
  `/opt/hmis-prod/.env`. `chmod 600` that file immediately — `deploy.sh` refuses to run without
  it. This discharges `.env.example:5`'s promise that *"the production key is generated and
  escrowed in Plan 11."*
- **Escrow it**: copy the value into the hospital's own secret-management procedure for infra
  credentials, then read it back from wherever it now lives and compare it byte-for-byte against
  what is in `.env` before treating this step as done. Losing `SECRET_KEY` invalidates every
  session and everything sealed under it; leaking it is a full compromise.
- **A SECOND SECRET NEEDS THE SAME ESCROW, MINTED THE SAME WAY, BY `deploy.sh` ITSELF**: the first
  time it runs, it mints `PGBACKREST_REPO1_CIPHER_PASS` into `/opt/hmis-prod/.env.pgbackrest`
  (`chmod 600`) and preserves it verbatim on every later run — watch for the line
  `MINTED A NEW REPOSITORY CIPHER PASSPHRASE`, printed exactly once. It is the client-side
  encryption passphrase (spec E-2) for every backup in the R2 bucket: **losing it makes every
  backup unreadable ciphertext, including to the owner; changing it orphans everything already
  written** while every new backup keeps succeeding — the single most dangerous secret in this
  deployment to mishandle, because the failure is silent until the day of a restore.
- **A THIRD SECRET JOINS THE CEREMONY (Plan 11c / D10): THE SMTP CREDENTIAL.** The six keys in
  `/opt/hmis-prod/.env.smtp` (`chmod 600`) are what let a critical alert reach a human being at
  all, and `SMTP_PASSWORD` — a mailbox password, or an app password minted for this purpose
  alone on a provider with 2-step verification — is the credential among them. **Escrow it the
  same way, at the same time, in the same place** as `SECRET_KEY` and the pgBackRest cipher
  passphrase, and read it back from wherever it now lives before calling the step done.
  - Losing it is the mildest of the three: the alert path goes silent and is repaired by
    minting a new app password, filling `.env.smtp`, and re-running `deploy.sh`. **But it goes
    silent WITHOUT SAYING SO** — nothing pages you to tell you that paging has stopped — which
    is why it belongs in the ceremony rather than in somebody's memory. Re-run the synthetic
    alert drill in the alert-path section after any rotation, and confirm the mail arrived.
  - `ALERT_EMAIL_TO` is not a secret but it is just as load-bearing: it is **who is woken up**.
    A distribution list is fine; an unattended mailbox defeats the entire stack.
- None of the three values is ever written to this file, a report, a commit, or a chat message
  (GC2) — this section names the procedure, never a value.

### R2 credentials procedure

- The five values (`R2_ENDPOINT`, `R2_BUCKET`, `R2_REGION`, `R2_ACCESS_KEY_ID`,
  `R2_SECRET_ACCESS_KEY`) live **only** at `/opt/hmis-prod/.env.r2`, `chmod 600`, and never enter
  git, a report, or a chat message — see `docker/prod/.env.prod.example` for the shape (values
  empty on purpose).
- `deploy.sh` reads them from that file on every run and derives
  `/opt/hmis-prod/.env.pgbackrest` (also `chmod 600`) — the six `PGBACKREST_*` names the binary
  reads, plus the cipher passphrase above. **Never hand-edit the derived file**; it is
  regenerated every run, with the cipher passphrase preserved.
- **To rotate the R2 access key**: update `.env.r2`, re-run `deploy.sh`. The derived file picks
  up the new key/secret; the cipher passphrase is untouched.
- **Owner-carried item (Decisions §6): mask the R2 endpoint under an owner-controlled domain
  later** — re-point one line in `.env.r2` (and `pgbackrest.conf`'s CA path only if the new
  endpoint needs a different CA) when that happens; nothing else in this deployment changes (D4).

### The restore drill, and how to read its verdicts

- `docker/prod/drill/restore-drill.sh`, installed to `/opt/hmis-prod/drill/restore-drill.sh` by
  `deploy.sh`, runs **weekly** via a host cron entry `deploy.sh` also installs (Saturday 22:00
  UTC = 03:30 IST Sunday, an hour after Saturday night's full) and logs to
  `/opt/hmis-prod/log/restore-drill.log`.
- **It restores for real, never a `--dry-run`** (Global Constraint 7 — a backup nobody has
  restored is a belief, not a backup): census the live cluster → incremental backup → restore
  into a throwaway scratch container (never production's own `PGDATA`) → boot a second postmaster
  on the restored data → run the migrator's own consistency check against it → assert the row
  count and the newest known event id came back → drop the scratch database and destroy the
  container.
- **Read the exit code first — it is the sole authoritative verdict**, quoted directly from the
  script's own comment: a run whose EXIT trap still fires an evented append does not turn a
  failed drill into a green one. `0` = passed; non-zero = failed, and the transcript above the
  failure names the step that broke.
- **The verdict is also appended to the hospital's own event log**: `backup.drill_passed` /
  `backup.drill_failed` (module `backup`, defined in `apps/core/src/kernel/retention/events.ts`),
  so it is visible through the same surfaces as every other fact this system records — stanza,
  the live and restored row counts, the asserted event id (nullable), and the backup/restore
  timings in seconds.
- **A run against an empty `events` table says so out loud** rather than silently skipping the
  check: `NO EVENT ID ASSERTED: the live events table was empty at census time`, while the row
  count and migration-journal checks still run. The first genuinely event-bearing drill is the
  first one after production actually records something.
- To rehearse the drill without touching the production repository, point it at a scratch prefix
  in the same bucket: `HMIS_DRILL_REPO_PATH=/hmis-prod-rehearsal-<name>
  docker/prod/drill/restore-drill.sh` — this never touches the live cluster's own credentials or
  the production prefix it backs up to.

### The accepted shared-box failure mode (D13)

Stage 1 runs `hmis-prod` on the **same box** as the dev/build stack (owner ruling 2, accepted with
the contention risk named up front). **The symptom this can produce is LATENCY, NEVER DATA.** The
two stacks are different Compose projects (`hmis` / `hmis-prod`), different Postgres CONTAINERS on
different VOLUMES on different PORTS (dev 5433, prod `127.0.0.1:5434`) — there is no shared table
for a `truncate`, a migration, or a schema change on one side to reach on the other. Per-service
resource limits (`docker-compose.prod.yml`'s `deploy.resources`) bound how much either side can
take from the other, so a heavy pipeline run or test suite pass on the dev side can make a live
UAT session feel slow; it cannot make it wrong. If a UAT session is sluggish while a pipeline is
running, check `docker stats` to see which side is using the CPU/IO before assuming anything is
broken — that is this accepted trade-off working as designed, not an incident.

### Stage-1 RPO/RTO — stated honestly for a single box

- **RPO ≈ the WAL-push interval.** Continuous archiving pushes each WAL segment as it fills, or at
  worst every `archive_timeout` (300 s — `docker-compose.prod.yml`'s `db` service `command`), so
  the worst-case data-loss window is about five minutes of writes, not the time since the last
  nightly full.
- **RTO ≈ measured restore time + bring-up.** A real restore of a bundled, encrypted backup out of
  the production R2 bucket measured **4 seconds** for a 33 MB / 1671-file cluster (the Plan 11a
  T4 gate) — that number grows with database size, but it is the honest starting point. Add the
  time to run `deploy.sh` end to end against a repaired or replacement box (image builds, then the
  full sequence above) for the complete recovery time.
- **THIS IS NOT SPEC §12'S <15-MINUTE RTO TARGET — that target assumes a standby ready to
  promote, and stage 1 has none** (no replication, no promotion, no fencing; all Plan 11b, stage
  2, a second machine). A real outage on this box means: repair or replace the box, run
  `deploy.sh`, restore from R2. Nothing in stage 1 is engineered to make that FAST; it is
  engineered to make it POSSIBLE and PRACTICED — the weekly drill above is what "practiced" means.

### Retention (D6/D7) — what is deleted, what never is, and how to place a legal hold

**Retention is OFF as shipped, and that is deliberate.** `RETENTION_ENABLED` defaults to `false`,
so the `retentionSweep` job runs nightly at **01:15 IST**, finds its work, and deletes nothing.
**Do not turn it on until counsel has signed the window** (Plan 11a ruling 6). Deleting a clinical
record is not a decision a deployment makes.

Read this whole section before you flip it. In particular, understand how to place a legal hold
*before* you enable deletion, not after.

**The three settings** (all optional, all defaulted in `config.ts`, all commented in
`.env.prod.example`):

| key | default | what it governs |
|---|---|---|
| `RETENTION_ENABLED` | `false` | the master switch. False = the sweep is inert. |
| `RETENTION_EVENTS_MONTHS` | `120` (10 years) | how much of the `events` history is kept |
| `NOTIFY_RETAIN_DAYS` | `180` | how long terminal `notifications` rows are kept |

**What the sweep does when it is enabled.**

1. **`events` are dropped a whole month at a time, as partitions — never row by row.** That is the
   entire point of partitioning by the retention unit (D5): a month leaves in one irreversible
   statement, or it does not leave at all.
2. **Three things are never dropped whatever the configuration says:** the `DEFAULT` partition,
   the current month, and the adjacent month. A month with no partition of its own cannot be
   dropped by definition.
3. **The trail goes with the month, and only with the month.** The same run prunes
   `event_idempotency` (by `recorded_at`), `event_deliveries` (by `updated_at`) and
   `event_dead_letters` (by `parked_at`) in the same window — because a partition drop otherwise
   *orphans* those rows and silently moves the growth problem one table over. A `retrying`
   delivery is **never** deleted at any age: its age says only that it has been failing for a long
   time, not that it is finished.
4. **Terminal `notifications` rows** (`sent` · `expired` · `suppressed` · `undeliverable`) older
   than `NOTIFY_RETAIN_DAYS` are pruned in bounded batches. **`queued` and `sending` are never
   pruned at any age** — a `sending` row is the only record that a message may already be with a
   patient.

**Everything it does is evented**, so the hospital's own event stream is the audit trail:
`retention.partition_dropped` · `retention.drop_blocked` · `retention.side_tables_pruned` ·
`retention.notifications_pruned`.

#### Placing a legal hold

**A hold is a row, not a setting.** It lives in `retention_legal_holds`, and the sweep reads it on
every run. There are two shapes.

A **patient hold** protects every month containing any event of that patient:

```sql
insert into retention_legal_holds (id, patient_id, reason, created_by)
values (
  '01J000000000000000000HOLD',              -- any ULID; the id grammar entities share
  '01HR0PATIENT00000000000001',             -- the patient
  'Matter 2026/114 — preservation order of 2026-08-20, per counsel',
  'owner:asharma'                           -- who placed it
);
```

A **global hold** — litigation's actual shape, "preserve everything from this period" — is the
same row with **`patient_id` left NULL**:

```sql
insert into retention_legal_holds (id, patient_id, reason, created_by)
values ('01J000000000000000000GLOB', null, 'Matter 2026/114 — blanket preservation', 'owner:asharma');
```

**Releasing a hold NEVER deletes the row.** `released_at` is the only way a hold stops applying,
so the record that a hold once existed survives it:

```sql
update retention_legal_holds set released_at = now() where id = '01J000000000000000000HOLD';
```

Listing what is currently in force:

```sql
select id, coalesce(patient_id, '(GLOBAL)') as scope, reason, created_at, created_by
from retention_legal_holds where released_at is null order by created_at;
```

#### What a hold actually protects — and how to read a refusal

An active hold protects **the month's events and the month's trail**: the partition is not
dropped, and the same month's `event_idempotency`, `event_deliveries` and `event_dead_letters`
rows are not pruned either. A **global** hold makes the companion prune a complete no-op.

*(That second half was a real gap: the hold originally saved the partition while the same run
deleted the month's delivery trail. Fixed in `8a9fb46`; if you are reading an older checkout,
check that `companionSweepCutoff` exists in `kernel/retention/sweep.ts`.)*

**A refusal is visible, not silent.** When a month is held, the sweep appends
`retention.drop_blocked` naming the partition, the month, the reason (`legal_hold_global` or
`legal_hold_patient`) and the hold's id. To see whether last night's sweep refused anything:

```sql
select recorded_at, payload from events
where name = 'retention.drop_blocked' order by recorded_at desc limit 20;
```

And to confirm a shortened companion prune, `retention.side_tables_pruned` carries the **clamped**
cutoff it actually used — so a run held back by a hold is readable in the stream rather than
inferred from a low count.

**One thing a hold does not currently cover:** the `notifications` prune runs on its own window
regardless of holds. That is a deliberate, narrow reading — a notification is the messaging
side-effect of an event, and the event itself is preserved — and it is a question for counsel
rather than for a deployment. If the answer ever changes, it is one guard on the prune's batch
loop, and the shape is written into the comment above it.

### Monitoring (D9)

- **Prometheus (`127.0.0.1:9090`) and Grafana (`127.0.0.1:3001`) join the same `hmis-prod`
  Compose project** and are reached over an SSH tunnel — no new public port ships:
  `ssh -L 3001:127.0.0.1:3001 -L 9090:127.0.0.1:9090 root@<box>`, then open
  `http://127.0.0.1:3001` locally. `node_exporter` and `postgres_exporter` publish nothing at
  all — Prometheus reaches both over the compose network by service name.
- **Grafana's login is the image's stock default** (`admin` / `admin`, forced change on first
  login) — change it the first time you tunnel in. No credential is generated or escrowed for it:
  the surface is loopback-only either way, and `deploy.sh`'s credential-minting block mints only
  `SECRET_KEY`'s companion (the pgBackRest cipher passphrase above) — nothing here adds a second
  one.
- **The provisioned dashboard** ("HMIS — production overview") reads per-job scheduler heartbeat
  staleness (`hmis_scheduler_heartbeat_staleness_seconds`, a SELECT against the already-shipped
  `scheduler_heartbeats` table — no new instrumentation), whether any job is currently failing,
  `pg_up` and active connections (postgres_exporter's own built-in collectors), and host
  CPU/memory/disk (node_exporter).
- **The alert rule carries two legs, deliberately** (`docker/prod/prometheus/alerts.yml`): a
  STALENESS threshold for a job that HAS a heartbeat row, and a MISSING-SERIES check (`absent()`)
  for a job that has NEVER started. A heartbeat row is created only on a job's first tick, so
  staleness alone reads green precisely when a job has never run at all — the missing-series leg
  is what catches that (proven by drill; the gate report carries the transcript).
- **A config-only edit to `prometheus.yml` or `alerts.yml` does not itself take effect on a
  redeploy** — the directory mount that fixed this exact problem for Caddy (T3-1) means
  `compose up -d` recreates nothing when only file CONTENTS changed. Reload Prometheus the same
  way `deploy.sh` reloads Caddy: `curl -X POST http://127.0.0.1:9090/-/reload` over the tunnel.
- **Loki is deliberately not here.** On one box, `docker compose -p hmis-prod logs <service>` and
  `journalctl` are the log story; aggregation earns its cost with a second machine (stage 2).

### The alert path (Plan 11c / D10) — what reaches the inbox, and what to do at 03:00

Until Plan 11c there was no alert *path*. Every rule in `prometheus/alerts.yml` evaluated
correctly, turned red on a page nobody had open, and reached **no human being** — which on a single
box with no on-call rotation is the same as having no alerting at all. The ninth compose service
closes it.

- **Alertmanager (`prom/alertmanager:v0.27.0`, `127.0.0.1:9093`)** joins the `hmis-prod` project.
  Prometheus reaches it by service name over the compose network (`alerting:` in
  `prometheus.yml`); the loopback publication is for `amtool` on the box and for an SSH tunnel, and
  no public port ships.
- **`severity: critical` is dispatched immediately** (`group_wait: 0s`) and **re-sent every 4
  hours** until it resolves — so a page slept through at 03:00 is still on the screen at 07:00.
  **`severity: warning` is batched** (`group_wait: 5m`, `group_interval: 4h`), so a bad afternoon
  produces one mail rather than forty. Both receivers send a resolved notice.
- **The credentials never enter git (GC2).** `docker/prod/alertmanager/alertmanager.yml.tpl` is a
  template carrying `__PLACEHOLDER__` tokens; `deploy.sh` step 2 renders it into
  `/opt/hmis-prod/alertmanager/alertmanager.yml` from the owner's `/opt/hmis-prod/.env.smtp` (six
  keys, chmod 600). **The password is not even in the rendered file** — it is written to a separate
  `smtp_password` file that `smtp_auth_password_file` points at. Both derived files are 600 and
  owned by the container's own uid.
- **Port 587 with STARTTLS, and this is measured rather than conventional.** On this box **465 and
  25 are blocked outbound** — a silent timeout with no output at all, the drop signature rather
  than a refusal (11c spike, two providers, IPv4 and IPv6). 465 is not a fallback; a provider that
  offers only implicit TLS on 465 needs a relay in front of it.
- **A missing or incomplete `.env.smtp` refuses the deploy**, with the six-key shape printed. That
  is deliberate: a deploy that "succeeded" with no alert path is the worst outcome available here,
  because an inert alert stack is indistinguishable from a quiet night right up until it isn't.
- **Re-pointing the mailbox is an edit to `.env.smtp` and a re-run of `deploy.sh`.** The script
  restarts alertmanager unconditionally after rendering, because Alertmanager reads its config only
  at startup and `compose up -d` does not recreate a service whose *definition* is unchanged — the
  same trap that left grafana and prometheus running on empty config for 35 minutes in Plan 11a.
- **Alertmanager is itself a scrape target as of Plan 11d** (`job_name: alertmanager` in
  `prometheus.yml`, reached by service name like everything else). It exists for exactly one
  reason: so the three rules in *When the alert path itself breaks* below can be written at all.

#### What actually reaches the inbox today

| alert | severity | means |
|---|---|---|
| `HmisSchedulerJobStaleInterval` | critical | one of the five `every(ms)` jobs has not ticked in 5 minutes |
| `HmisSchedulerJobMissing` | critical | a job has **never** reported a heartbeat — the blind spot a staleness threshold cannot see |
| `HmisSchedulerJobStaleDaily` | warning | a daily job missed its run (26h threshold) |
| `HmisBackupDrillOverdue` | critical | no restore drill has passed in over 8 days |
| `HmisBackupDrillFailed` | critical | the most recent restore drill **failed** |
| `HmisAlertmanagerDown` | critical | the alert sink itself is gone or crash-looping — **read the limit below before trusting this one** |
| `HmisAlertNotificationsFailing` | critical | Alertmanager is up and the mail is not going out: a rotated app password, a bouncing mailbox, an SMTP host that stopped answering |
| `HmisPrometheusCannotReachAlertmanager` | critical | Prometheus cannot hand its alerts over — the link between the two, which neither one's own health page reports |
| `HmisMetricsDatabaseUnreachable` | critical | postgres-exporter cannot read the database (or is down). Every job and backup alert is blind while it lasts, and the per-job `HmisSchedulerJobMissing` mails are muted by an Alertmanager inhibit rule, because they would all be false |
| *(mode changes)* | — | not email: `ops.mode_changed` reaches the owner as an in-app alert through the alerts bell |

#### When the alert path itself breaks (Plan 11d / D7)

Until Plan 11d, **nothing watched the thing that carries every other alert.** A rotated app
password, a bouncing mailbox and a crash-looping Alertmanager all looked exactly like a quiet
night. Three rules in `docker/prod/prometheus/alerts-meta.yml` — a third rule file beside
`alerts.yml` and `alerts-backup.yml` — close that, and Alertmanager became a scrape target purely
so they could be written.

**What you WILL be told, by email:**

- **The mail is failing** (`HmisAlertNotificationsFailing`). This is the likeliest real failure by
  a wide margin — the sink is up, and the credential or the mailbox is broken — and Alertmanager
  can still deliver an alert *about* it, because a failing email receiver does not stop it
  evaluating or routing. The counter behind the rule climbs about six times a minute for as long
  as the failure lasts (measured against a refused SMTP dial), so the alert keeps being re-sent
  rather than appearing once and going quiet.

**What you will NOT be told, and it is arithmetic rather than an oversight:**

- **An alert about a broken Alertmanager cannot be delivered by that Alertmanager.** On one box
  there is no second sink and no on-call rotation to fall back to. If Alertmanager is dead,
  `HmisAlertmanagerDown` and `HmisPrometheusCannotReachAlertmanager` turn red where you can SEE
  them — Prometheus's own `/alerts` on `http://127.0.0.1:9090` and Grafana on
  `http://127.0.0.1:3001`, both through the tunnel in step 3 below — and **no mail arrives.**
  `HmisPrometheusCannotReachAlertmanager` is at least evaluated by a *different process* than the
  one that is broken, which is why it is worth having even when it cannot be posted.
- **So the practical rule is that a silent week is not proof.** If nothing at all has arrived for
  an unusually long stretch, run the synthetic drill under *Silences, and testing the path* below.
  That one action is what distinguishes "nothing is wrong" from "nothing is being delivered", and
  it takes under a minute.
- The genuinely out-of-band answer — a watchdog on a **second machine** plus a deadman's switch —
  is Plan 11b's, where a second machine exists to host it. It is not half-built here.

**A rule file is only as real as its install.** `apps/core/test/deploy-parity.test.ts` fails the
build if `prometheus.yml` loads a rule file `deploy.sh` does not install, if `deploy.sh` installs
one nothing loads, or if a service whose config directory `deploy.sh` populates is left out of the
restart loop — the three ways a monitoring change has silently shipped INERT on this box before.

#### At 03:00, in order

1. **Read the subject line.** `[HMIS CRITICAL]` is a page; `[HMIS]` is a digest and can wait for
   morning.
2. **Is the hospital serving?** `curl -fsS https://<site>/api/health` from anywhere — **`/api`, and
   it matters**: since Plan 11g the API lives under `/api/*` and a bare `https://<site>/health`
   is served by the SPA handler, so it answers HTTP 200 with an HTML page whether or not the API
   is alive. A green answer here is JSON (`{"status":"ok",…}`). If it is green, the floor is
   working and you are debugging a background job, not an outage — the answer is probably
   morning.
3. **If it is not green**, tunnel in and look:
   `ssh -L 3001:127.0.0.1:3001 -L 9090:127.0.0.1:9090 -L 9093:127.0.0.1:9093 root@<box>`, then
   Grafana on `http://127.0.0.1:3001` and Prometheus's own `/alerts` on `http://127.0.0.1:9090`.
4. **`docker compose -p hmis-prod ps`** and **`… logs --tail 100 <service>`**. A service in
   `Restarting` is the answer; there is no cluster to fail over to and no standby to promote.
5. **If the floor cannot work, declare `downtime` from the mode desk with a note.** That is what
   the banner and the paper kit are for, and it is a faster path back to a working hospital than
   any repair you will attempt at 03:00. Declare `degraded`/`normal` on the way back out.
6. **Backup drill alerts are never an emergency at 03:00** — they are an emergency *this week*.
   Read `/opt/hmis-prod/log/restore-drill.log`, then
   `docker exec --user postgres hmis-prod-db-1 pgbackrest --stanza=hmis check`, and run the drill
   by hand once you understand why it stopped passing. Until it passes, treat the backups as
   unproven.

#### Silences, and testing the path

- **Silence a known-noisy alert while you fix it**, rather than muting the mailbox:
  `docker exec hmis-prod-alertmanager-1 amtool --alertmanager.url=http://127.0.0.1:9093 silence add alertname=HmisBackupDrillOverdue --duration=24h --comment="drill re-run scheduled"`.
  Silences survive a redeploy because Alertmanager's state is on a **named volume**
  (`alertmanager_data`) — without one, every recreate would forget every silence and strand an
  anonymous volume on the box.
- **Prove the path end to end** after any change to the mailbox:
  ```
  docker exec hmis-prod-alertmanager-1 amtool --alertmanager.url=http://127.0.0.1:9093 \
    alert add alertname=HmisAlertPathDrill severity=critical \
    --annotation=summary="synthetic drill — ignore"
  docker exec hmis-prod-alertmanager-1 amtool --alertmanager.url=http://127.0.0.1:9093 alert --output=extended
  docker compose -p hmis-prod logs --tail 50 alertmanager
  ```
  The alert's `receivers` field is where you read that it routed to `owner-immediate`;
  **Alertmanager redacts the receiver URL in its own notify log** (`Post "<redacted>"`), so do not
  expect the log to name the SMTP endpoint. Then check the inbox — the log saying the notify
  succeeded and a human seeing the mail are two different facts, and only the second one is the
  thing this stack exists to deliver.

### Production run commands (§2.58 correction)

FORK-A resolved to **COMPILED**: production never runs through `tsx`. The images `deploy.sh`
builds run `node dist/src/main.js` (api), `node dist/src/worker.js` (worker) and
`node dist/scripts/migrate.js` (the migrator) — named directly in `docker-compose.prod.yml`'s
`command:` for each service.

**This corrects a run command that has been silently broken since Plan 07.** The dev command this
README's **Run locally** section documents (`start:dev`, i.e. `tsx watch src/main.ts`) crashes at
`OpdRealtimeRegistrar.onModuleInit`: `tsx`'s transformer (esbuild) emits no `design:paramtypes`
metadata for Nest's constructor injection, so a class-typed dependency resolves to `undefined` and
the crash surfaces the first time that dependency is used. `tsc` — what
`pnpm --filter @hmis/core build` runs, and what `deploy.sh` builds the production image with —
DOES emit that metadata, so the compiled api starts clean: measured serving a `200`
(`degraded`/`worker: stale` with no worker running, `ok` with one) `/health` response in the Plan
11a spike, faster to first response than the (non-booting) `tsx` path it replaces. Production
sidesteps the bug class entirely by never transpiling on boot — this is not a fix for `tsx`'s dev
experience, and `start:dev`'s crash remains something to know about rather than something this
plan repairs.
