---
type: decision
id: "0103"
title: "Pharmacy P1 money rulings: UPI id, when a rate claim is drafted, short-pay while a claim is open, min/max cover"
description: "Owner rulings of 2026-11-29 for #1073, #1072 and #1067: the pharmacy UPI QR pays the hospital UPI id tele-call uses; a supplier rate claim is drafted when a bill's excess over the contract is at least Rs 50; once sent, the next payment run pays the contract rate; suggested min/max cover follows the Stores 0101 rule."
generated: { by: agent:claude, at: 2026-11-29 }
verified: []
status: stable
ruling: ruled
tags: [pharmacy, purchase, money]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1073, resource: "docs/specs/1073-pharmacy-upi-qr.md", title: "Spec: UPI QR at the counter" }
  - { id: spec-1072, resource: "docs/specs/1072-supplier-rate-claim.md", title: "Spec: supplier rate claim" }
  - { id: spec-1067, resource: "docs/specs/1067-pharmacy-min-max-short-book.md", title: "Spec: suggested min/max" }
---
# 0103 — Pharmacy P1 money rulings

- **Date:** 2026-11-29   **Status:** Ruled
- **Area:** pharmacy, purchase, money

## Decision

The owner approved the eight pharmacy P1 specs (#1066–#1073) with the recommended answers ("Yes, build all eight"):

1. **UPI id (#1073).** The pharmacy's UPI QR pays the hospital UPI id already set in billing for tele-call. A separate
   pharmacy id later is a new ruling.
2. **When a rate claim is drafted (#1072).** Any excess over the supplier's own contract beyond rounding counts, and a
   claim is drafted when the bill's total excess is at least Rs 50.
3. **Short-pay while a claim is open (#1072).** Yes: once the claim is sent, the next payment run pays the contract rate;
   the supplier's credit note closes the claim without a second deduction.
4. **Min/max cover (#1067).** The Stores rule of 0101: safety days V15 / E7 / D3, then A7 / B15 / C30; an unclassed
   drug counts as Essential and B.

## Consequences / how to apply

- Changing any threshold or day count above is a new ruling, not an edit of this one.
