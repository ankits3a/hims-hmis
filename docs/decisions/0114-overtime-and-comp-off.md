---
type: decision
id: "0114"
title: "Overtime and comp off: who earns overtime, comp off instead of double pay, approval up to 3 days late, 30-minute steps"
description: "Owner money rulings of 2026-12-22 (#1236): nurses, technicians, support and office staff earn overtime; work on a weekly off or holiday earns comp off for 60 days, not double pay; the head may approve up to 3 days after the shift; payable overtime rounds down to 30 minutes. HMIS records hours and days only."
generated: { by: agent:claude, at: 2026-12-22 }
verified: []
status: stable
ruling: ruled
tags: [hr, overtime, leave, payroll, attendance, roster]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1236, resource: "docs/specs/1236-hr-overtime-comp-off.md", title: "Spec: HR-9 overtime approvals and comp off" }
---
# 0114 — Overtime and comp off

- **Date:** 2026-12-22   **Status:** Ruled
- **Area:** hr, attendance, roster, payroll (#1236)

## What the owner ruled (2026-12-22)

1. **Who earns overtime:** nurses, technicians, support and office staff. Doctors, faculty, residents and managers do
   not; they get the on-call or duty allowance instead.
2. **Work on a weekly off or a hospital holiday** earns comp off, taken within 60 days or it lapses. Not double pay.
3. **Late approval:** the department head may approve overtime up to 3 days after the shift. After that it is not paid.
4. **Rounding:** payable overtime counts in 30-minute steps, rounded down.

## What is decided (standard practice; the owner may change any of it)

1. Ward sisters and the nursing superintendent count as managers. Pharmacists earn overtime. Fixed-term staff earn it;
   outsourced staff do not. HR can set yes or no on a person's job.
2. Permanent, fixed-term, resident and intern staff earn comp off. Guest consultants and outsourced staff do not.
3. A full shift on an off day earns 1 day; 4 hours or more earns half a day.
4. Whoever decides a person's leave decides their overtime. Entering it for them approves it. Nobody decides their own.
5. HMIS gives the outside payroll team hours and days, never an amount of money (payroll is outsourced).
6. No permission is added. The payroll list needs `attendance.all.read` and the role `hr_head` or `hr_payroll`.
