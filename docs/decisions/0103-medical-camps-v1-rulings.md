---
type: decision
id: "0103"
title: "Medical camps v1: two camps a month, a 15-day free-consult pass, thermal and A4 cards, the existing SMS vendor, coordinator and front desk call"
description: "Owner's answers for the medical camps module (#1156): camp scale, equipment, the one-time pass, the messaging vendor and who makes follow-up calls. The test discount % is still open."
generated: { by: agent:claude, at: 2026-12-07 }
verified: []
status: stable
ruling: ruled
tags: [camps, opd, billing, notify, money]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1156, resource: "docs/specs/1156-medical-camps.md", title: "Spec: Medical camps v1" }
---
# 0103 — Medical camps v1: the owner's answers

- **Date:** 2026-12-07   **Status:** Ruled (the test discount % is open)
- **Area:** camps, OPD, billing, notify; money (#1156)

## Decision

The hospital runs free village medical camps and converts the patients it sees there into hospital visits. The owner,
2026-12-07:

- **Two camps a month.** The first is on 26 December 2026.
- **5G mobile internet** at the camp, on phones and a laptop.
- **Two printers:** a 3-inch thermal printer and an A4 printer.
- **The one-time pass covers the consult and is valid 15 days.**
- **The pass covers one consult in any OPD department** (owner, 2026-12-08: "any department is fine"), not only the
  camp doctor's.
- **The test discount % is not decided yet.** It is a per-camp setting that defaults to 0 % until the owner sets it.
- **SMS goes through the hospital's existing SMS vendor**, the one the kernel's SMS adapter already uses.
- **Follow-up calls:** a dedicated follow-up coordinator and the front desk both make them.
- **No PM-JAY path in v1:** the hospital is not empanelled under PM-JAY yet.

The spec's "Decisions" section lists what the agent decided as standard practice on top of these: the pass as an OPD
concept that makes the visit a free revisit (the internal-referral precedent of 2026-09-24), one use per pass, web camp
screens, browser printing of the card and the risk thresholds.

## Open

- The test discount % and how it is applied at the lab bill (a later issue).
- A legal read on the consent wording before any IVR call is built.
