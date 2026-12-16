---
type: decision
id: "0105"
title: "An administrator may map a login to an attendance-machine person that matches by neither mobile nor Aadhaar, with a written reason; today's attendance on the Users list is for attendance.all.read only"
description: "Owner ruling of 2026-12-08 (#1161): the Users drawer maps logins to the attendance machine's list; a hand map that no key supports needs the administrator's reason and is audited; the automatic rule is unchanged; the Users list's attendance column shows today's word only to those who may read everyone's attendance."
generated: { by: agent:claude, at: 2026-12-08 }
verified: []
status: stable
ruling: ruled
tags: [attendance, users, staff, privacy]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1161, resource: "docs/specs/1161-attendance-map-users-drawer.md", title: "Spec: map attendance from the Users drawer" }
  - { id: d0060, resource: "docs/decisions/0060-staff-attendance.md", title: "Staff attendance from the attendance machine" }
---
# 0105 — Mapping by hand with a reason, and who sees today's attendance on the Users list

- **Date:** 2026-12-08   **Status:** Ruled
- **Area:** attendance, users (#1161)

## What is ruled (owner, 2026-12-08)

1. **A mapping by hand may go against the keys.** On Admin → Users, an administrator (`auth.users.manage`)
   can map a login to a person on the attendance machine's list even when neither the mobile nor the
   Aadhaar matches. They must write a reason (10 to 200 characters, no long number). The link is stored
   with source `hand`, and the event `attendance.person_linked` carries the administrator as actor and
   the reason. Owner's choice between "allow, with a reason" and "proof only": allow, with a reason.
2. **The automatic rule does not change.** The sync still links only by Aadhaar, or by a mobile that
   exactly one active machine person and one active login share (decision 0060, point 5). It never
   undoes or re-points a link, hand-made or not.
3. **Today's attendance on the Users list is for managers.** The list's ATTENDANCE column shows today's
   word (In, Out, Not in, Leave, Off, with the time for In and Out) only to holders of
   `attendance.all.read`. Other user administrators see Mapped / Not mapped / Two matches, and the server
   sends them no day status. The read is audited as `attendance.read` (view `today`).

## Relation to decision 0060

Decision 0060 point 5 ("matching a person is by mobile number or Aadhaar only") still binds the
automatic rule. For the HAND it is replaced by point 1 above. Decision 0060 is not superseded as a whole.

## DECIDED by the agent (standard practice; the owner may change)

- The "machine" shown for a person is the device of their newest stored punch, because the machine's
  staff list has no machine field.
- The Map panel shows the last four digits of a mobile only when that mobile matches the login.
