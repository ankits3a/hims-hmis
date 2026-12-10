---
issue: 1182
status: approved
approved: 2026-12-10
---
# SPEC — HR-4: My HR on the web and in the staff app (#1182)

Status: APPROVED 2026-12-10 under the owner's authorization ("write all the HR spec and execute them"). Built on HR-0
to HR-3 (#1178–#1181). Coding runs on Opus at medium effort.

## What it is for

Each person sees their own HR record in the staff app and on the web, and asks HR to correct a detail instead of
phoning. Short words on the phone (owner, 2026-10-09).

## Decided (DECIDED)

- **`GET /hr/me`** returns the caller's own record only:
  - name, staff code, designation, department, grade, employment type, manager's name
  - joining date, probation end and confirmation date, contract end
  - own mobile, email and emergency contact
  - leave balances (HR-2), credentials with status words (HR-1), training status (HR-3)
  
  A login with no staff record gets `{ linked: false }`.
- **Never shown to the person:** checklist items, exit reason, HR notes, other people.
- **Correction requests:**
  - The person asks to change mobile, email, emergency contact, date of birth or name spelling.
  - The request is `hr_correction_requests`: field, new value, note, status (open, applied or declined),
    decided by, and a decision note.
  - HR applies or declines it in a "Requests" list (`hr.staff.manage`). Applying it changes the record and writes
    the audit event.
  - The person sees the status. A declined request's reason is shown only to that person, never in a notification
    (decision 0069 pattern).
- **Phone:** a new "My HR" screen from the account menu, with four short cards: Job, Leave, Credentials, Training.
  A card shows warnings only, for example "BLS expires in 20 days" or "Induction due".
- **Web:** `/me/hr` in the user menu, with the same content.
- **Home card on the phone:** shown only when something needs the person, such as an expiring credential or overdue
  training. Otherwise nothing is shown.

## Done means

- **D1** `GET /hr/me` returns the caller's own record with leave, credentials and training. It never returns another
  person's data, and an unlinked login gets `{ linked: false }`.
- **D2** A correction request for mobile is stored as open. HR applying it changes the record's mobile and writes an
  audit event. HR declining it with a note leaves the record unchanged.
- **D3** The person sees their requests with status. The notification on a decline carries no decline note.
- **D4** The phone "My HR" screen renders the four cards from a stub, and shows the home card only when there is a
  warning (mobile jest).
- **D5** The web `/me/hr` renders the record and files a correction request (vitest).
