---
type: decision
id: "0110"
title: "Stores Receive goods from a bill photo: the reader never fills the counted quantity, and the same photo drafts the supplier bill for accounts"
description: "Owner rulings for filling a Stores goods receipt from a photo of the supplier's bill or sheet (#1166): who confirms the count, and whether the reading also drafts the supplier bill."
generated: { by: agent:claude, at: 2026-12-16 }
verified: []
status: stable
ruling: ruled
tags: [stores, procurement, money, ai]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1166, resource: "docs/specs/1166-stores-receive-from-bill.md", title: "Spec: Stores Receive goods from a bill photo" }
  - { id: d0106, resource: "docs/decisions/0106-stores-bulk-items-vision.md", title: "Stores bulk items from photos or spreadsheets" }
---
# 0110 — Stores Receive goods from a bill photo

- **Date:** 2026-12-11 (answers), 2026-12-16 (spec approved)   **Status:** Ruled
- **Area:** stores; procurement, money, AI (#1166)

## Decision

Receive goods can read the supplier's bill, delivery note or sheet with the vision reader that decision 0106 already
allows for supplier bills and delivery notes (same provider, terms and daily AI cap). Asked two questions with a
recommended answer each, the owner took both recommendations on 2026-12-11:

1. **The counted quantity is never pre-filled from the bill.** The reader fills item, billed quantity, rate, batch and
   expiry. The storekeeper confirms each line ("Same as bill") or types the count, or confirms all lines at once after
   seeing the list ("All match the bill"). The physical count stays a person's act.
2. **The same photo drafts the supplier bill for accounts.** When the receipt posts, one draft supplier bill is made from
   the bill number, date, rates and GST read from the photo. Accounts checks and books it on the Paying desk as for any
   bill. The reader never books, holds or pays a bill.

The owner approved the spec on 2026-12-16 ("#1166 approved").

## Why

Retyping a bill at the store door is slow and error-prone. Reading it once serves both the receipt and the bill. The
count stays a person's act because a bill states what was sent, not what arrived.

## Consequences / how to apply

- A delivery note, or a photo with no readable bill number, drafts no bill. A bill number already used for that supplier
  this year drafts none, and accounts is told why (the existing duplicate check).
- Every existing receipt check is unchanged: the 2 % price check, the PO approver/receiver pair, the second person's QC
  and post.
