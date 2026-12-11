---
type: decision
id: "0110"
title: "HR module: HMIS keeps the staff record, joining and leaving; payroll is outsourced and HMIS only reads it; only the owner, the HR/payroll head and accounts see everyone's pay"
description: "Owner rulings of 2026-12-10 (#1178): payroll is run by an outside team through the attendance system and HMIS builds no payroll engine; salary visibility is limited to three roles; HR-0 builds the staff record with dated job rows, one-step joining and leaving, access closed at the end of the last working day, and a separate HR head role."
generated: { by: agent:claude, at: 2026-12-10 }
verified: []
status: stable
ruling: ruled
tags: [hr, staff, users, payroll, privacy, attendance, roster]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1178, resource: "docs/specs/1178-hr-staff-record.md", title: "Spec: HR-0 staff record, joining and leaving in one step" }
  - { id: d0109, resource: "docs/decisions/0109-attendance-register-hr-payroll.md", title: "Attendance register for HR & payroll" }
  - { id: d0069, resource: "docs/decisions/0069-staff-leave-and-copilot-confirmed-acts.md", title: "Staff leave and copilot-confirmed acts" }
---
# 0110 — The HR module: the staff record, joining and leaving; payroll read-only

- **Date:** 2026-12-10   **Status:** Ruled
- **Area:** hr, users, roster, attendance, payroll (#1178; the HR series #1179–#1186)

## What the owner ruled (2026-12-10)

1. **Payroll is outsourced.** Another team runs payroll through the attendance system. HMIS builds no payroll
   engine and calculates no pay. It will READ finalised payroll (payslips, runs, full-and-final) through that
   system's API once the vendor provides it (#1186), and shows each person their own payslip.
2. **Who sees everyone's pay:** the owner, the HR/payroll head and accounts. Nobody else.
3. **No written HR policy existed.** A draft HR Policy v1 is with the owner. Where the law or the policy leaves a
   choice that is not money or law, HMIS uses standard Indian corporate-hospital practice and marks it DECIDED.

## What is decided for HR-0 (standard practice, under the owner's "approved. go ahead")

1. **A person exists in HR without a login.** HR creates the staff record; an administrator still creates
   logins. Admin → Users shows "Waiting for a login", and a login created from it carries the record's staff code
   and is linked in the same transaction (`kernel/auth/user-create-hooks.ts`, so the kernel does not import hr).
2. **Job details are dated rows.** A transfer, promotion or change of type takes effect from its date; history is
   kept and shown newest first.
3. **Leaving never waits for the clearance checklist.** The law requires the final settlement within 2 working
   days of leaving, whatever the checklist says. Access closes at the end of the last working day by a job
   (`closeAccessDue`, every 2 minutes); death, dismissal and absconding close access at once ("Exit now"). A
   login closes through the same deactivation the administrator uses, so the last-administrator lock-out check
   still applies.
4. **Duties after the last working day** are told to the department's roster publishers ("Duties to cover");
   the reason for leaving is never in a notification.
5. **A new role, HR head (`hr_head`):** `hr.staff.read`, `hr.staff.manage` and `attendance.all.read`. The
   owner and the Medical Superintendent read the staff list (`hr.staff.read`). The HR & payroll role of decision
   0109 is unchanged.
6. **Minimal personal data** (DPDP): no Aadhaar number or hash; contact fields only for `hr.staff.read`
   holders.
7. **Phone screens** come later (#1182).
