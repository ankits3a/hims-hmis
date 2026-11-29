---
type: decision
id: "0102"
title: "The supplier-payment reference check covers pharmacy too: pharmacy pays suppliers by NEFT/RTGS as well, and patient receipts (UPI, cash) are untouched"
description: "Owner ruling on the open question from Stores S6a (#1116): the bank-reference shape and no-reuse checks apply to pharmacy supplier payments as built; patient money at the pharmacy counter is a billing tender and is not part of this check."
generated: { by: agent:claude, at: 2026-11-29 }
verified: []
status: stable
ruling: ruled
tags: [pharmacy, materials, stores, money]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1116, resource: "docs/specs/1116-stores-paying-desk.md", title: "Spec: S6 paying desk and auditor agent" }
  - { id: d0101, resource: "docs/decisions/0101-stores-buying-paying-assets-rulings.md", title: "Stores S4–S7 rulings" }
---
# 0102 — The supplier-payment reference check covers pharmacy too

- **Date:** 2026-11-29   **Status:** Ruled
- **Area:** pharmacy, materials, stores; money (#1116)

## Decision

Stores S6a added a check on every supplier payment recorded from the day it ships, pharmacy's included: the bank
reference must have the shape of its mode (NEFT 16 letters and digits, RTGS 22, UPI 12 digits) and must not repeat an
earlier payment's reference of the same mode. The open question was whether pharmacy supplier payments get the check
or only a warning at first.

The owner, 2026-11-29: pharmacy pays its suppliers by NEFT and RTGS as well; it receives money from patients mostly by
UPI and cash.

- **Paying suppliers (pharmacy and Stores alike):** NEFT, RTGS, UPI, cheque and cash. The check applies as built: a
  reference of the wrong shape, or one already used on an earlier payment of the same mode, is refused. No warn-only
  mode is added.
- **Receiving from patients at the pharmacy counter (UPI, cash):** this is a billing tender, not a supplier payment.
  S6a does not touch it.

## Why

One book (decision 0099 Q4) means one rule for every supplier payment. A wrong or reused bank reference is caught at
entry, before it reaches the books or the Tally export; the payer retypes it from the bank's advice.

## Consequences / how to apply

- No code change: `REFERENCE_SHAPES` and the `utr_reused` check in `materials/payments.ts` stand.
- The payer copies the UTR from the bank's NEFT/RTGS advice, and for UPI the 12-digit UPI reference number (not the
  payment app's own transaction id).
