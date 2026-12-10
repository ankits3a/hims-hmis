---
issue: 1181
status: approved
approved: 2026-12-10
---
# SPEC — HR-3: mandatory training register (#1181)

Status: APPROVED 2026-12-10 under the owner's authorization ("write all the HR spec and execute them"). Built on HR-0
(#1178). Coding runs on Opus at medium effort.

## What it is for

NABH asks for evidence that every person has had their mandatory training. HR Policy v1 section 13 lists the courses.
HR-3 keeps the register and shows who is due or overdue.

## Decided (DECIDED)

- **Courses** (`hr_training_courses`; HR can add more and switch them off):

| Key | Name | Who | Valid for |
| --- | --- | --- | --- |
| induction | Induction (fire safety, biomedical waste, infection control, hand hygiene, patient rights, emergency codes, POSH awareness, data privacy) | Everyone | Once; due within 7 days of joining |
| bls | Basic Life Support | Clinical | 24 months |
| fire_drill | Fire drill | Everyone | 12 months |
| nursing_competency | Nursing competency assessment | Nurses | 12 months |

- **Audience words:** "Everyone" means every staff record that is not left, outsourced included. "Clinical" and
  "Nurses" use the same grade and type rules as HR-1.
- **Records** (`hr_training_records`): staff id, course, done on, valid until (done on + validity, or none), session
  id, recorded by, note. A record is never edited; a wrong one is marked void with a reason.
- **Status per person and course:**
  - Done, valid until date.
  - Due soon: within 30 days of expiry, or within the 7-day induction window.
  - Overdue.
  - Not needed: outside the course's audience.
- **Session:** HR records a session once (course, date, trainer name, note) and ticks the people who attended. Each
  person gets a record. The picker filters by department and shows each person's status for that course.

## What is built

- **API** (`hr.staff.read` / `hr.staff.manage`):
  - `GET /hr/training/courses`, `POST /hr/training/courses`, `PATCH /hr/training/courses/:key`
  - `POST /hr/training/sessions` (course, date, trainer, staffIds[])
  - `GET /hr/training/due?course=&departmentId=&status=`
  - `GET /hr/staff/:id/training`, `POST /hr/training/records/:id/void`
- **Web:** a Training tab under HR, with course cards showing overdue and due-soon counts, "Record a session", and
  the due list. A "Training" section in the staff drawer. A chip "Training overdue" on `/hr/staff`.

## Done means

- **D1** The four courses are seeded. A course HR adds appears in the course list. A switched-off course drops out of
  the due lists.
- **D2** Recording a session for 3 people creates 3 records with valid-until set from the course's validity.
  Induction has no end date.
- **D3** For a given date, a clinical person with BLS done 25 months ago is Overdue, one with BLS done 23 months ago is
  Due soon, and a clerk shows Not needed for BLS.
- **D4** A person who joined 8 days before the date without induction is Overdue for induction. One who joined 3 days
  before is Due soon.
- **D5** Voiding a record needs a reason, and the person's status falls back to the previous valid record.
- **D6** The Training tab shows the course cards and records a session, and the staff drawer shows Training (vitest).
