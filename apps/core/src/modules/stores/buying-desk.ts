import { and, desc, eq, inArray, isNotNull, notInArray } from "drizzle-orm";
import { orgDepartments, purchaseOrders, storesPurchaseRequestLines, storesPurchaseRequests, supplierBills, vendors } from "../../kernel/db/schema";
import { STORES_AWARD_SIGN, STORES_BUYING_MANAGE, holds } from "./access";
import { holdsTier, listAwards } from "./awards";
import { buyGroups, buyNow, groupableRequests } from "./buy-groups";
import { listBuyExceptions } from "./buy-exceptions";
import { openProposals } from "./buyer-agent";
import { holdsRole } from "./buying-common";
import { listRfqs } from "./rfq";
import type { WireBuyGroup, WireBuyingDesk, WireStoresPoRow } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * STORES S5b (#1115, spec "Buying desk") — THE DESK'S ONE READ: Buy now, the lines still to group, the groups, the RFQs,
 * the awards and the POs made from awards; S5c adds the agent's open drafts and the single-source / emergency requests
 * (to anyone else, only those waiting on them). A reader who is not the buyer (a committee member, the owner) gets only the
 * awards waiting for them; the phone sheet opens one award or PO by its id.
 *
 * #1154 (R4, spec item 7) — the one Buying screen draws each purchase as one line through seven steps (asked → billed),
 * so the same read also says, beside rows it already returned: each group's asks (number, priority, department) and where
 * each line's estimate came from; each PO's delivery date, the bill booked against it and whether the reader holds its
 * tier. Nothing here writes, and no row a reader could not see before is added.
 */
export async function buyingDesk(db: Db, actor: Actor, now: Date = new Date()): Promise<WireBuyingDesk> {
  const buy = await holds(db, actor, STORES_BUYING_MANAGE);
  const can = { buy, approveAward: await holds(db, actor, STORES_AWARD_SIGN), owner: await holdsRole(db, actor, "owner") };
  const awards = await listAwards(db, actor, now);
  const exceptions = await listBuyExceptions(db, actor, now);
  if (!buy) return { can, buyNow: [], groupable: [], groups: [], rfqs: [], awards, pos: [], proposals: [], exceptions };
  const rows = await db.select({ po: purchaseOrders, legal: vendors.legalName, trade: vendors.tradeName }).from(purchaseOrders)
    .innerJoin(vendors, eq(vendors.id, purchaseOrders.vendorId)).where(isNotNull(purchaseOrders.awardId)).orderBy(desc(purchaseOrders.createdAt)).limit(100);
  const billed = await billedOn(db, rows.map((r) => r.po.id));
  const pos: WireStoresPoRow[] = [];
  for (const { po, legal, trade } of rows) {
    pos.push({
      id: po.id, poNo: po.poNo, status: po.status, vendorName: trade ?? legal, totalPaise: po.totalPaise, tier: po.approvalTier as "head" | "owner" | null,
      awardId: po.awardId, createdAt: po.createdAt.toISOString(),
      expectedDate: po.expectedDate, billedOn: billed.get(po.id) ?? null, mayApprove: po.status === "pending_approval" && (await holdsTier(db, actor, po)),
    });
  }
  return {
    can, buyNow: await buyNow(db, actor, now), groupable: await groupableRequests(db, actor, now), groups: await withAsks(db, await buyGroups(db, actor, now)),
    rfqs: await listRfqs(db, actor, now), awards, pos, proposals: await openProposals(db, now), exceptions,
  };
}

/** The newest bill date booked against each PO (a draft not yet booked, or a cancelled bill, is no bill). */
async function billedOn(db: Db, poIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (poIds.length === 0) return out;
  const bills = await db.select({ poId: supplierBills.purchaseOrderId, day: supplierBills.billDate }).from(supplierBills)
    .where(and(inArray(supplierBills.purchaseOrderId, poIds), notInArray(supplierBills.status, ["draft", "cancelled"])));
  for (const b of bills) if (b.poId !== null && (out.get(b.poId) ?? "") < b.day) out.set(b.poId, b.day);
  return out;
}

/** Each group's asks (number, priority, source, department) and each line's estimate source, in two reads for all groups. */
async function withAsks(db: Db, groups: WireBuyGroup[]): Promise<WireBuyGroup[]> {
  const prIds = [...new Set(groups.flatMap((g) => g.lines.map((l) => l.prId)))];
  if (prIds.length === 0) return groups;
  const prs = await db.select({ pr: storesPurchaseRequests, code: orgDepartments.code, name: orgDepartments.name }).from(storesPurchaseRequests)
    .leftJoin(orgDepartments, eq(orgDepartments.id, storesPurchaseRequests.departmentId)).where(inArray(storesPurchaseRequests.id, prIds));
  const lines = await db.select({ prId: storesPurchaseRequestLines.prId, lineIdx: storesPurchaseRequestLines.lineIdx, source: storesPurchaseRequestLines.estimateSource })
    .from(storesPurchaseRequestLines).where(inArray(storesPurchaseRequestLines.prId, prIds));
  const byId = new Map(prs.map((r) => [r.pr.id, r] as const));
  const source = new Map(lines.map((l) => [`${l.prId}:${String(l.lineIdx)}`, l.source as "contract" | "last" | "requester"] as const));
  return groups.map((g) => ({
    ...g,
    lines: g.lines.map((l) => {
      const s = source.get(`${l.prId}:${String(l.lineIdx)}`);
      return s === undefined ? l : { ...l, estimateSource: s };
    }),
    asks: [...new Set(g.lines.map((l) => l.prId))].flatMap((id) => {
      const r = byId.get(id);
      if (r === undefined) return [];
      return [{
        prId: id, prNo: r.pr.prNo, priority: r.pr.priority as "routine" | "urgent" | "emergency", source: r.pr.source as "department" | "central" | "planner" | "copilot",
        department: r.pr.departmentId === null || r.code === null || r.name === null ? null : { id: r.pr.departmentId, code: r.code, name: r.name },
      }];
    }),
  }));
}
