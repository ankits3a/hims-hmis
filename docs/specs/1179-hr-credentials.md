---
issue: 1179
status: approved
approved: 2026-12-10
---
# SPEC — HR-1: credentials and privileges on the staff record, with expiry reminders (#1179)

Status: APPROVED 2026-12-10 under the owner's authorization ("write all the HR spec and execute them … I will see the
build on staging in the morning"). Built on HR-0 (#1178). Coding runs on Opus at medium effort.

## What it is for

NABH requires a verified credential file for every clinical person, and procedure privileges for every doctor. The
hospital policy (section 13) asks HMIS to remind the person and their head before anything expires. The roster
already stores credentials (`staff_credentials`, `modules/roster/credentials.ts`), and its validator already blocks a
post whose required credential has expired (`credential_expired`). HR-1 gives HR the screen and the reminders, and
adds privileges.

## Decided (DECIDED; the owner may change any)

- **Credentials stay in roster's `staff_credentials`.** The hr module reads and writes them through roster's
  `index.ts` (`recordCredential`, `verifyCredential`, `credentialsOf`, `expiringCredentials`). There is no second
  table. They are keyed by login, so a person without a login shows "Needs a login for credentials".
- **Maker and checker:** the person who verifies a credential is never the one who added it, nor its holder.
- **Status words:** Valid · Expires in N days (90 days or fewer) · Expired · Not verified.
- **Missing registration:** a person whose grade or employment type is clinical has no valid council registration
  (`nmr`, `smr`, `nursing_council`, `pharmacy_council`). Doctor grades count professor to intern and medical
  officer; nurse grades count nursing superintendent, ward sister and staff nurse; pharmacist counts pharmacist;
  residents and interns count by type.
- **Privileges:** a new table `hr_privileges` with: holder (staff id), procedure (free text, up to 120 characters),
  granted on, granted by (login), review due (granted on + 3 years), withdrawn on and withdrawn reason. Withdrawing
  needs a reason. "Review due" means within 60 days or past.
- **Reminders:** a daily job sends ONE notification at each of 90, 60 and 30 days before `valid_to`, to the holder and
  to their department's roster publishers. A threshold already sent is not sent again (a sent-reminders table, or the
  event log). There is no reminder for credentials with no end date.
- **No new blocking in HR-1.** The roster block exists. An OT booking block on a missing privilege is a follow-up issue.

## What is built

- **API** (`hr.staff.read` / `hr.staff.manage`):
  - `GET /hr/staff/:id/credentials`, `POST /hr/staff/:id/credentials`,
    `POST /hr/staff/:id/credentials/:credId/verify`
  - `GET|POST /hr/staff/:id/privileges`, `POST /hr/staff/:id/privileges/:pid/withdraw`
  - list filters `credentials=expired|expiring|missing|unverified` and `privilegeReview=due`
- **Web:** a "Credentials" section in the HR staff drawer (status words, Add, Verify) and a "Privileges" section
  (Grant, Withdraw), plus four chips on `/hr/staff`: Expired, Expiring, Missing registration, Review due.
- **Job:** `hr.credential_reminders`, daily at 07:00 IST.

## Done means

- **D1** HR adds a credential to a person with a login through `POST /hr/staff/:id/credentials`. Verifying it as the
  same login that added it, or as the holder, is refused with `verifier_conflict`. A third login with
  `hr.staff.manage` verifies it.
- **D2** `GET /hr/staff/:id/credentials` gives each credential the right status word for a date: Valid, Expires in N
  days, Expired, or Not verified.
- **D3** The list filter `credentials=missing` returns a staff nurse with no valid `nursing_council`, and does not
  return a clerk (admin grade).
- **D4** The reminder job, run on the dates 90, 60 and 30 days before `valid_to`, notifies the holder and the
  department's publishers once per threshold. Running it twice on the same date sends nothing new.
- **D5** Granting a privilege sets review due to 3 years later. Withdrawing one without a reason is refused. The
  `privilegeReview=due` filter lists a privilege whose review is due within 60 days.
- **D6** The web drawer shows Credentials and Privileges with the status words, and the Expired chip filters the list
  (vitest screen test).
