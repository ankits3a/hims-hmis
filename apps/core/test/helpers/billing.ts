import { newId } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import { billingConfig, invoiceLines, invoices, roles } from "../../src/kernel/db/schema";
import { createUser } from "../../src/kernel/auth/identity";
import { createSession } from "../../src/kernel/auth/sessions";
import { assignRole, grantPermissionToRole, syncPermissions } from "../../src/kernel/auth/permissions";
import { seedSodPairs } from "../../src/kernel/auth/sod";
import { approveRequest } from "../../src/kernel/approvals/decisions";
import { registerApprovalType } from "../../src/kernel/approvals/types";
import { approvalFlowDefinition } from "../../src/kernel/approvals/flow";
import { activateDefinition, createDraft } from "../../src/kernel/workflow/definitions";
import { loadConfig } from "../../src/kernel/config";
import { withTx } from "../../src/kernel/db/client";
import { ModuleRegistry } from "../../src/kernel/modules/loader";
import {
  activateVersion, createDraftVersion, createService, roundTotalToRupee, setTariffItem, submitVersion,
  TARIFF_REVISION_APPROVAL_TYPE, upsertAdjustmentRule, upsertGstCategory, upsertGstSettings,
} from "../../src/modules/tariff";
import { registerBillingApprovalTypes } from "../../src/modules/billing/approval-types";
import { loadBillingConfig } from "../../src/modules/billing/config";
import { nextDocNo } from "../../src/modules/billing/series";
import { istDay } from "../../src/modules/billing/time";
import { beginClose, openSession } from "../../src/modules/billing/sessions";
import { CREDIT_EXTEND_PERMISSION, issueInvoice, previewInvoice } from "../../src/modules/billing/invoices";
import { requestCredit } from "../../src/modules/billing/credit-requests";
import type { Db } from "../../src/kernel/db/client";
import type { IssueInvoiceResult } from "../../src/modules/billing/invoices";

export const testCfg = loadConfig({ DATABASE_URL: "postgres://unused", SECRET_KEY: process.env.SECRET_KEY! });

async function ensureRole(db: Db, key: string): Promise<void> {
  await db.insert(roles).values({ key, title: key }).onConflictDoNothing();
}

/** A user holding the given role keys at hospital scope, with a live session token — the
 * test/helpers/opd.ts `mkUser` precedent, kept local here so billing's test helper carries no
 * cross-module test import. */
async function mkUser(db: Db, username: string, roleKeys: string[]): Promise<{ id: string; token: string; actor: Actor }> {
  const { id } = await createUser(db, { username, fullName: username, password: "p1234567" });
  for (const key of roleKeys) {
    await ensureRole(db, key);
    await assignRole(db, { userId: id, roleKey: key, scopeType: "hospital" });
  }
  const { token } = await createSession(db, testCfg, id);
  return { id, token, actor: { type: "user", id } };
}

export type BillingBaseFixture = {
  consultNewServiceId: string;
  consultRenewalServiceId: string;
  genericServiceId: string;
  tariffVersionId: string;
  drafter: Actor;
  activator: Actor;
  owner: Actor;
};

/**
 * Everything most billing tests start from: billing_config 'main' (D-17 dev defaults) + roles
 * cashier/billing_manager + the five billing approval types + a fully activated tariff context —
 * two OPD-consult services + one generic taxable service (all priced 50000 paise, restated by
 * T5), the exempt-healthcare "consultation" GST category + the taxable 1200bps "pharmacy"
 * category, and one D-8 charity discount cap (maxBps 5000, approvalAboveBps 3000 — T5's Step 1
 * restates these exact numbers). Every row is built through the OWNING module's public API (the
 * Plan 06 e2e registration pattern, tariff/context.test.ts's seedFullValidConfig) — never a
 * hand-rolled insert into another module's table (spec §4 module isolation).
 */
export async function seedBillingBase(db: Db): Promise<BillingBaseFixture> {
  await seedSodPairs(db);
  await ensureRole(db, "cashier");
  await ensureRole(db, "billing_manager");

  const drafter = await mkUser(db, "billing_seed_drafter", []);
  const activator = await mkUser(db, "billing_seed_activator", []);
  const owner = await mkUser(db, "billing_seed_owner", ["owner"]);

  // tariff_revision approval type (the Plan 06 e2e registration pattern, context.test.ts's
  // beforeEach) — needed so a draft tariff version below can be submitted and activated.
  const tariffDef = await createDraft(
    db,
    drafter.actor,
    approvalFlowDefinition({
      typeKey: TARIFF_REVISION_APPROVAL_TYPE, title: "Tariff Revision", approverRole: "owner", closureSlaMinutes: 1440,
    }),
  );
  await activateDefinition(db, activator.actor, tariffDef.definitionId);
  await registerApprovalType(db, activator.actor, {
    typeKey: TARIFF_REVISION_APPROVAL_TYPE, title: "Tariff Revision", approverRole: "owner",
    urgencyClass: "routine", actFirstAllowed: false,
  });

  // Two consult services (the D8 fee branch) + one generic taxable service.
  const consultNew = await withTx(db, (tx) =>
    createService(tx, drafter.actor, { code: "OPD-CONSULT-NEW", name: "OPD Consultation (New)", category: "consultation" }),
  );
  const consultRenewal = await withTx(db, (tx) =>
    createService(tx, drafter.actor, { code: "OPD-CONSULT-RENEWAL", name: "OPD Consultation (Renewal)", category: "consultation" }),
  );
  const generic = await withTx(db, (tx) =>
    createService(tx, drafter.actor, { code: "GENERIC-SERVICE", name: "Generic taxable service", category: "pharmacy" }),
  );

  await withTx(db, (tx) =>
    upsertGstCategory(tx, drafter.actor, {
      category: "consultation", sacCode: "999312", exempt: true, rateBps: 1800, specialRule: null, thresholdPaise: null,
    }),
  );
  await withTx(db, (tx) =>
    upsertGstCategory(tx, drafter.actor, {
      category: "pharmacy", sacCode: "3004", exempt: false, rateBps: 1200, specialRule: null, thresholdPaise: null,
    }),
  );
  await withTx(db, (tx) => upsertGstSettings(tx, drafter.actor, { compositeHealthcareExempt: true, caSigned: false }));

  await withTx(db, (tx) =>
    upsertAdjustmentRule(tx, drafter.actor, {
      ruleKey: "CAP-CHARITY", sourceKey: "manual", title: "Charity discount cap",
      params: { discountCategory: "charity", maxBps: 5000, approvalAboveBps: 3000 },
    }),
  );

  const draft = await withTx(db, async (tx) => {
    const d = await createDraftVersion(tx, drafter.actor, {});
    await setTariffItem(tx, drafter.actor, d.versionId, consultNew.serviceId, 50000);
    await setTariffItem(tx, drafter.actor, d.versionId, consultRenewal.serviceId, 50000);
    await setTariffItem(tx, drafter.actor, d.versionId, generic.serviceId, 50000);
    return d;
  });
  const submitted = await withTx(db, (tx) => submitVersion(tx, drafter.actor, draft.versionId));
  await approveRequest(db, owner.actor, { approvalId: submitted.approvalId, note: "seed-billing base" });
  await activateVersion(db, activator.actor, draft.versionId, new Date("2026-01-01T00:00:00Z"));

  // billing_config 'main' — DEV PLACEHOLDERS, CA sign-off required (D-17/§19); mirrors
  // seed-billing.ts's own values so a test config and the seeded runtime config never drift.
  await db
    .insert(billingConfig)
    .values({
      id: "main",
      cashWarnPaise: 15_000_000,
      cashBlockPaise: 20_000_000,
      panThresholdPaise: 5_000_000,
      refundBankAbovePaise: 1_000_000,
      creditCapPaise: 500_000,
      outstandingCapPaise: 2_000_000,
      outstandingCapMode: "warn",
      feeBps: { upi: 0, card: 150 },
      reconTolerancePaise: 100,
      seriesPrefixes: { invoice: "INV", receipt: "RCP", credit_note: "CN", voucher: "RFV" },
      chargeRules: { opdConsult: { new: consultNew.serviceId, renewal: consultRenewal.serviceId } },
      degradedTender: false,
      caSigned: false,
      updatedAt: new Date(),
    })
    .onConflictDoNothing();

  await registerBillingApprovalTypes(db, activator.actor);

  return {
    consultNewServiceId: consultNew.serviceId,
    consultRenewalServiceId: consultRenewal.serviceId,
    genericServiceId: generic.serviceId,
    tariffVersionId: draft.versionId,
    drafter: drafter.actor,
    activator: activator.actor,
    owner: owner.actor,
  };
}

/** A user holding the cashier role, with a live session token. */
export async function mkCashier(db: Db, username: string): Promise<{ id: string; token: string; actor: Actor }> {
  return mkUser(db, username, ["cashier"]);
}

/**
 * A user holding `billing_manager` — the approver role on ALL FIVE billing approval types
 * (approval-types.ts). Every module lane that is approval-gated needs one, and it must be a
 * DIFFERENT user from the requester: the kernel's seeded `requester_approver` SoD pair refuses a
 * self-decision, which is the structural half of the variance (D9) and refund (D6) guards.
 */
export async function mkBillingManager(db: Db, username: string): Promise<{ id: string; token: string; actor: Actor }> {
  return mkUser(db, username, ["billing_manager"]);
}

/**
 * REAL as of T4 (this function no longer shapes the row directly — it calls the shipped
 * `openSession`, the ACTING cashier's own open session, D9). The signature is unchanged from
 * T3's placeholder, so every caller (T5-T8's fixtures) needs no changes.
 */
export async function openSessionFor(db: Db, cashier: { id: string }, floatPaise: number): Promise<{ id: string }> {
  const { id } = await openSession(db, { type: "user", id: cashier.id }, floatPaise);
  return { id };
}

/** Submits a cashier's close count through the shipped `beginClose` (a mismatch leaves the drawer `closing`). `now` is the close's clock. */
export async function submitCountFor(db: Db, cashier: { id: string }, denominations: Record<string, number>, now?: Date): Promise<{ status: string }> {
  const row = await beginClose(db, { type: "user", id: cashier.id }, { denominations }, now);
  return { status: row.status };
}

/**
 * A fully settled invoice for one service, paid in EXACT cash - the fixture T6-T8 start from.
 * The cashier must ALREADY hold an open session (`openSessionFor`): a receipt is drawer-bound
 * (D9), and opening one inside a fixture would hide the very requirement T5 asserts. The line is
 * priced through `previewInvoice` first so the tender matches `netPayable` exactly and nothing is
 * left unallocated.
 */
export async function issuePaidInvoice(
  db: Db,
  cashier: { id: string; actor: Actor },
  input: { patientId: string; serviceId: string; qty?: number; encounterId?: string },
  now: Date = new Date(),
): Promise<IssueInvoiceResult> {
  const lines = [{ lineId: newId(), serviceId: input.serviceId, qty: input.qty ?? 1 }];
  const preview = await previewInvoice(db, { encounterId: input.encounterId, lines }, now);
  return issueInvoice(db, cashier.actor, {
    draftId: newId(),
    patientId: input.patientId,
    encounterId: input.encounterId,
    lines,
    receipt: { tenders: [{ mode: "cash", amountPaise: preview.totals.netPayablePaise }] },
  }, now);
}

/**
 * A fully settled invoice for one service, paid by a NON-CASH tender (upi/card) carrying the
 * given settlement reference -- the T9 recon fixture. Otherwise identical to `issuePaidInvoice`:
 * the line is priced through `previewInvoice` first so the tender matches `netPayable` exactly,
 * which is what lets `expectedNetPaise` (stamped by `insertReceiptWithTenders`, invoices.ts, at
 * CAPTURE) land on a hand-derivable number for the recon suite.
 */
export async function issuePaidInvoiceByTender(
  db: Db,
  cashier: { id: string; actor: Actor },
  input: { patientId: string; serviceId: string; mode: "upi" | "card"; refText: string; qty?: number; encounterId?: string },
  now: Date = new Date(),
): Promise<IssueInvoiceResult> {
  const lines = [{ lineId: newId(), serviceId: input.serviceId, qty: input.qty ?? 1 }];
  const preview = await previewInvoice(db, { encounterId: input.encounterId, lines }, now);
  return issueInvoice(db, cashier.actor, {
    draftId: newId(),
    patientId: input.patientId,
    encounterId: input.encounterId,
    lines,
    receipt: { tenders: [{ mode: input.mode, amountPaise: preview.totals.netPayablePaise, refText: input.refText }] },
  }, now);
}

/**
 * Grants `billing.credit.extend` to a role through the kernel's own registry-checked path (never a
 * raw role_permissions insert). T11's manifest is what declares the permission in production, so a
 * one-permission registry stands in for it until then. Every dues fixture needs it: an invoice can
 * only be left unsettled through D2's credit lane.
 */
export async function grantCreditExtend(db: Db, roleKey = "cashier"): Promise<void> {
  const registry = new ModuleRegistry();
  registry.install({
    key: "billing", title: "Billing", menu: [], permissions: [CREDIT_EXTEND_PERMISSION], subscriptions: [],
  });
  await syncPermissions(db, registry);
  await grantPermissionToRole(db, registry, roleKey, CREDIT_EXTEND_PERMISSION);
}

/**
 * OWNER RULING 2026-09-28 — BLIND COUNT. Grants `billing.session.read` — the existing "oversight of
 * cashier sessions somebody else owns" permission, which is what lets a supervisor still read a
 * drawer's expected cash before its count — through the same registry-checked path as above.
 * (`seedBillingBase` makes `billing_manager` a bare role; this is what gives it the supervisor's
 * read in a unit test.)
 */
export async function grantDrawerSupervisor(db: Db, roleKey = "billing_manager"): Promise<void> {
  const permission = "billing.session.read";
  const registry = new ModuleRegistry();
  registry.install({ key: "billing", title: "Billing", menu: [], permissions: [permission], subscriptions: [] });
  await syncPermissions(db, registry);
  await grantPermissionToRole(db, registry, roleKey, permission);
}

/**
 * GAP A3 (owner ruling 2026-09-28: credit is the owner's) — files a `billing_credit_owner` request
 * through the shipped `requestCredit` (the requester must hold `billing.credit.extend`) and has the
 * OWNER grant it through the kernel's own `approveRequest`. Returns the approval id the counter then
 * passes as `credit.approvalId`. `amountPaise` must be the invoice's exact remainder.
 */
export async function grantOwnerCredit(
  db: Db,
  requester: Actor,
  owner: Actor,
  input: { draftId: string; patientId: string; amountPaise: number; reason?: string },
): Promise<string> {
  const { approvalId } = await requestCredit(db, requester, {
    draftId: input.draftId, patientId: input.patientId, amountPaise: input.amountPaise,
    reason: input.reason ?? "fixture: the owner lets this go out unpaid",
  });
  await approveRequest(db, owner, { approvalId, note: "owner grants the credit (test)" });
  return approvalId;
}

/**
 * An invoice left carrying DUES - the fixture T6's ledger tests start from. An open session is
 * needed whenever a part payment is taken.
 *
 * GAP A3 (owner ruling 2026-09-28: credit is the owner's) — by default the dues are an internal
 * `holdUntilPaid` bill (UNSETTLED, `creditExtended = false`, no approval): the ledger tests only need
 * an unpaid invoice. Pass `ownerCredit` for a genuinely CREDIT-EXTENDED invoice: the cashier (who must
 * then hold `billing.credit.extend`, `grantCreditExtend`) files the request and that owner grants it
 * for the exact remainder.
 */
export async function issueDuesInvoice(
  db: Db,
  cashier: { id: string; actor: Actor },
  input: {
    patientId: string; serviceId: string; qty?: number; receiptPaise?: number; encounterId?: string;
    ownerCredit?: { owner: Actor };
  },
): Promise<IssueInvoiceResult> {
  const receiptPaise = input.receiptPaise ?? 0;
  const draftId = newId();
  const lines = [{ lineId: newId(), serviceId: input.serviceId, qty: input.qty ?? 1 }];
  const reason = "fixture: the patient settles at the dues counter";
  let unpaid: { credit: { reason: string; approvalId: string } } | { holdUntilPaid: { reason: string } };
  if (input.ownerCredit !== undefined) {
    const preview = await previewInvoice(db, { encounterId: input.encounterId, patientId: input.patientId, lines });
    const approvalId = await grantOwnerCredit(db, cashier.actor, input.ownerCredit.owner, {
      draftId, patientId: input.patientId, amountPaise: preview.totals.netPayablePaise - receiptPaise, reason,
    });
    unpaid = { credit: { reason, approvalId } };
  } else {
    unpaid = { holdUntilPaid: { reason } };
  }
  return issueInvoice(db, cashier.actor, {
    draftId,
    patientId: input.patientId,
    encounterId: input.encounterId,
    lines,
    receipt: receiptPaise > 0 ? { tenders: [{ mode: "cash", amountPaise: receiptPaise }] } : undefined,
    ...unpaid,
  });
}

/** One invoice line, SHAPED — every money field supplied rather than priced. See `shapeInvoiceWithLine`. */
export type ShapedInvoiceLine = {
  serviceId: string;
  serviceName?: string;
  category?: string;
  sacCode?: string;
  rateBps?: number;
  exempt?: boolean;
  qty: number;
  unitPaise: number;
  grossPaise: number;
  discountPaise: number;
  taxableBasePaise: number;
  cgstPaise: number;
  sgstPaise: number;
};

/**
 * An invoice and ONE line inserted directly against T1's schema, carrying money values chosen by
 * the caller instead of produced by the pricing engine.
 *
 * DISCLOSED SHAPING, and why it is unavoidable: the engine computes `grossPaise = unitPaise x qty`
 * (modules/tariff/pricing.ts), so no priced line can ever carry the Fixture Book's B-06 line —
 * gross 10000 at qty 3 — because 10000 is not divisible by 3. B-06 is the plan's fully worked
 * cumulative partial refund and T7's tests must land its numbers as ROWS, so the stored line is
 * shaped here. That is also the strongest possible fixture for D4's actual rule: a credit note
 * derives its shares from the STORED line and never re-prices, so a line the engine could not have
 * produced is exactly what proves nothing is being re-derived. Every other billing fixture keeps
 * going through `issueInvoice`; the T4 precedent (tests shaping rows against T1's schema) is the
 * house convention this follows.
 *
 * `unitPaise` is stored as given and is NOT reconciled with `grossPaise` — for B-06 they cannot
 * agree, and that disagreement is the whole point above.
 */
export async function shapeInvoiceWithLine(
  db: Db,
  input: { patientId: string; tariffVersionId: string; issuedBy?: string; at: Date; line: ShapedInvoiceLine },
): Promise<{
  invoiceId: string; invoiceNo: string; lineId: string;
  lineNetPaise: number; rawTotalPaise: number; netPayablePaise: number; roundingPaise: number;
}> {
  const cfg = await loadBillingConfig(db);
  const { line } = input;
  const lineNetPaise = line.taxableBasePaise + line.cgstPaise + line.sgstPaise;
  const { roundedPaise, roundingPaise } = roundTotalToRupee(lineNetPaise);
  const invoiceId = newId();
  const lineId = newId();

  const invoiceNo = await withTx(db, async (tx) => {
    const allocated = await nextDocNo(tx, cfg, "invoice", input.at);
    await tx.insert(invoices).values({
      id: invoiceId,
      invoiceNo: allocated,
      patientId: input.patientId,
      encounterId: null,
      tariffVersionId: input.tariffVersionId,
      intendedPayer: "self",
      buyerGstin: null,
      buyerLegalName: null,
      grossPaise: line.grossPaise,
      discountPaise: line.discountPaise,
      taxableBasePaise: line.taxableBasePaise,
      cgstPaise: line.cgstPaise,
      sgstPaise: line.sgstPaise,
      rawTotalPaise: lineNetPaise,
      roundingPaise,
      netPayablePaise: roundedPaise,
      creditExtended: false,
      creditReason: null,
      creditApprovalId: null,
      issuedBy: input.issuedBy ?? "shaped",
      issuedAt: input.at,
      serviceDay: istDay(input.at),
    });
    await tx.insert(invoiceLines).values({
      id: lineId,
      invoiceId,
      lineNo: 1,
      serviceId: line.serviceId,
      serviceName: line.serviceName ?? "Shaped service",
      category: line.category ?? "pharmacy",
      qty: line.qty,
      unitPaise: line.unitPaise,
      grossPaise: line.grossPaise,
      regulatedClamp: null,
      candidates: [],
      winner: null,
      discountPaise: line.discountPaise,
      taxableBasePaise: line.taxableBasePaise,
      sacCode: line.sacCode ?? "3004",
      rateBps: line.rateBps ?? 1200,
      exempt: line.exempt ?? false,
      exemptReason: null,
      cgstPaise: line.cgstPaise,
      sgstPaise: line.sgstPaise,
      netPaise: lineNetPaise,
    });
    return allocated;
  });

  return {
    invoiceId,
    invoiceNo,
    lineId,
    lineNetPaise,
    rawTotalPaise: lineNetPaise,
    netPayablePaise: roundedPaise,
    roundingPaise,
  };
}
