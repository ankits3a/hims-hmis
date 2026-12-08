---
issue: 1161
status: built
approved: 2026-12-08
---
# SPEC — Map attendance from the Users drawer, and a today column on Admin → Users (#1161)

Status: APPROVED 2026-12-08 by the owner. Rulings in decision 0105. BUILT 2026-12-08 as specified; D1–D9 were red
against `main` before the build. Changed against the text below: none in behaviour. The Map panel also shows why the
automatic rule held a person back (`needsAttention`), and D1's test was amended before the first push to state that
field. "Linked" reads "Mapped" on the Users screen, in English and Hindi.

## What the owner asked (2026-12-08)

Map each HMIS login to its person on the attendance machine's list from Admin → Users. Keep mobile, Aadhaar and
roles in the same drawer. When mapping, search the machine's list and see enough about each person (department,
machine) to pick the right one. Add an attendance column beside NAME, ROLES, STATUS and SIGN-IN. Once mapped, each
person sees their own attendance in the staff app (those screens already exist and are unchanged).

## Rulings (owner, 2026-12-08)

- A mapping by hand is allowed when neither the mobile nor the Aadhaar matches, with a typed reason (10 to 200
  characters, no long number). The audit event records the administrator and the reason. This replaces, for the
  hand only, the 2026-10-09 rule "match by mobile or Aadhaar only"; the automatic rule is unchanged.
- The list's ATTENDANCE column shows today's word (In, Out, Not in, Leave, Off, with the time for In and Out) only to
  holders of `attendance.all.read` (owner, Medical Superintendent, Attendance Committee). Other user administrators
  see Mapped / Not mapped / Two matches, and the server sends them no day status.

## Build

1. The drawer gets an "Attendance & ID" section: mobile and Aadhaar edited in place (no separate dialog), the mapping
   state, the mapped person, and Map / Unmap.
2. The Map panel lists the machine people who match the login by mobile or Aadhaar first, then a search of the
   machine's list by name, pin, department or post (two letters or more). Each row: name, pin, department, post,
   active or left, joining date, the machine of the person's last punch and its date, "mobile matches ••1234" or
   "Aadhaar matches" when it does, and "mapped to <user>" when taken. The machine's staff list carries no machine,
   so the machine shown is the device of the last stored punch (DECIDED).
3. A matching pair maps with one click. A pair that does not match needs a reason first, then maps with source `hand`.
4. Mapping is refused when the machine person is mapped to another login, or the login is already mapped. Unmap first.
5. The sync never undoes or re-points a mapping made by hand.
6. The ATTENDANCE column, per the ruling above. Today's word: an odd count of today's punches is In, an even count
   (two or more) is Out, none is Leave or Off when the machine's day, leave list or holiday list says so, else Not in.
7. The New user form gets the Aadhaar box (it already has mobile).
8. One migration lets `att_staff.link_source` hold `hand`.

## Done means

- **D1** The Map panel's search returns machine people with department, post, pin, active or left, joining date, and
  the last punch's machine and date.
- **D2** A pair that matches by mobile or Aadhaar is listed first for that login and maps with no reason asked.
- **D3** A pair that does not match is refused without a reason; with a reason it maps with source `hand`, and the
  event records the administrator and the reason.
- **D4** A machine person mapped elsewhere, or a login already mapped, is refused, with or without a reason.
- **D5** A sync run after a mapping by hand leaves the mapping unchanged.
- **D6** A holder of `attendance.all.read` sees today's word per mapped login on the Users list; an administrator
  with only `auth.users.manage` sees Mapped / Not mapped, and the server's answer to them has no day status.
- **D7** Mobile and Aadhaar save inside the drawer; the Aadhaar is shown back only as `XXXX XXXX 1234`.
- **D8** A new user created with an Aadhaar has it saved through the identity route (hash plus last four digits).
- **D9** After a mapping by hand, that login's `GET /attendance/me` answers linked with today; before it, not linked.
