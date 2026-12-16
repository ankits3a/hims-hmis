---
type: decision
id: "0106"
title: "Stores bulk items: register pages and supplier bills may be read by the lab-slip vision provider; a second person signs opening quantities"
description: "Owner rulings for adding Stores items in bulk from photos or spreadsheets (#1164): what may be photographed, which vision provider reads it and on what terms, the cost limit, and who confirms."
generated: { by: agent:claude, at: 2026-12-08 }
verified: []
status: stable
ruling: ruled
tags: [stores, procurement, money, ai, privacy]
supersedes: []
superseded_by: []
sources:
  - { id: spec-1164, resource: "docs/specs/1164-stores-bulk-items.md", title: "Spec: Stores bulk items from photos or spreadsheets" }
  - { id: d0082, resource: "docs/decisions/0082-lab-slip-image-to-model.md", title: "Lab slip image to model" }
---
# 0106 — Stores bulk items from photos or spreadsheets

- **Date:** 2026-12-08   **Status:** Ruled
- **Area:** stores; procurement, money, AI (#1164)

## Decision

The owner asked that staff can add stock items in bulk from photos (read by a vision model) or from a spreadsheet,
and that it be smart, agentic and easy to use. Asked five questions with a recommended answer each, the owner said
"Go ahead with your recommendations":

1. **What is photographed:** pages of the old stock register, and supplier bills and delivery notes. Photos of the items
   or their labels come later, as their own issue. These documents carry no patient data.
2. **What is created:** missing items, and, where a quantity is given, the opening stock of the store the user picks.
3. **Provider and terms:** the same vision provider and terms as lab slips (decision 0082): Gemini on the paid tier,
   OpenRouter only when no Gemini key is set and only with data collection denied; never an Anthropic model for this.
   The cost counts against the daily AI limit of decision 0064.
4. **Who:** the store manager uploads and confirms the items; a second person (the storekeeper) signs the opening
   quantities before stock posts. The uploader cannot sign.
5. **Spreadsheets:** any layout; the agent maps the columns and asks only about the ones it cannot place. A template
   is offered for download.

## Why

Loading hundreds of items by hand is the slowest part of starting the store; photos and any sheet remove the retyping,
while the person-confirms and second-signature rules keep the books honest.

## Consequences / how to apply

- Nothing is saved from a model's reading until a person confirms; every created item passes the same checks as the
  existing import (`importStoresItems`), including the duplicate check.
- One audit event per batch names the source files and who confirmed and signed.
