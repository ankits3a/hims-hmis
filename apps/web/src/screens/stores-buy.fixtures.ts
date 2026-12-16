import type {
  WireAward, WireBuyGroup, WireBuyingDesk, WireComparative, WirePurchaseRequest, WireRfq, WireStoresPoRow,
} from "@hmis/contracts";

/**
 * #1154 (R4) — test fixtures for the one Buying screen: an ask, a group at any step, its quote request, the choice, the
 * orders. Dates are made from the clock the test runs on (a reply-by in the past or future, a delivery date days ago),
 * never pinned, so the "late" and "sealed" rules are read against the same clock the code reads.
 */
export const DAY_MS = 86_400_000;
/*
  ONE clock reading for the whole module, still the real clock the code reads. Read per call, two asks made a
  millisecond apart carried different `raisedAt`s, and the Buying list (newest first) swapped them: CI went red at
  random on `stores-buy-model.test.ts` (2026-12-16, on a PR that touched no Stores file).
*/
const NOW = Date.now();
export const iso = (offsetDays: number): string => new Date(NOW + offsetDays * DAY_MS).toISOString();
export const istDayOffset = (offsetDays: number): string => new Date(NOW + offsetDays * DAY_MS + 330 * 60_000).toISOString().slice(0, 10);

export const ICU = { id: "d1", code: "ICU", name: "ICU" };

export const pr = (id: string, over: Partial<WirePurchaseRequest> = {}): WirePurchaseRequest => ({
  id, prNo: `MPR261110000${id.slice(-1)}`, source: "department", priority: "routine", note: null, status: "requested",
  department: ICU, shelfId: "s1", raisedBy: { id: "u2", name: "Sister" }, raisedAt: iso(-1),
  lines: [{ lineIdx: 0, itemId: "i1", itemCode: "FU-WCH-0001", itemName: "Wheelchair", baseUom: "piece", qtyBase: 2, unitEstimatePaise: 800_000, estimateSource: "requester", onContract: false, equipment: false, answers: null }],
  estimatePaise: 1_600_000, band: "A", split: null, budget: { month: "2026-11", pct: 82, over: false, noBudget: false }, stamp: null, ...over,
});

export const group = (id: string, over: Partial<WireBuyGroup> = {}): WireBuyGroup => ({
  id, label: null, band: "B", estimatePaise: 4_800_000, equipment: false, split: false, status: "grouped",
  lines: [{ prId: `p-${id}`, lineIdx: 0, itemId: "i9", itemName: "Hand sanitiser 500 ml", qtyBase: 300, baseUom: "bottle", estimatePaise: 4_740_000, groupId: id, estimateSource: "last" }],
  rfqId: null, awardId: null, quotes: 0, createdAt: iso(-3),
  asks: [{ prId: `p-${id}`, prNo: `MPR261110009${id.slice(-1)}`, priority: "routine", source: "department", department: ICU }],
  ...over,
});

export const VENDORS = [{ vendorId: "v1", name: "Supplier A" }, { vendorId: "v2", name: "Supplier B" }, { vendorId: "v3", name: "Supplier C" }];

export const rfq = (id: string, groupId: string, over: Partial<WireRfq> = {}): WireRfq => ({
  id, rfqNo: `RFQ261110000${id.slice(-1)}`, groupId, band: "B", equipment: false, status: "sent", replyBy: iso(-1), deliveryDate: null,
  invitees: VENDORS.map((v) => ({ ...v, kyc: "complete" as const, quoted: true })),
  lines: [{ itemId: "i9", itemName: "Hand sanitiser 500 ml", qtyBase: 300, baseUom: "bottle" }],
  sent: { by: { id: "u1", name: "Buyer" }, at: iso(-3), channel: "email", vendorIds: VENDORS.map((v) => v.vendorId) }, received: 3, ...over,
});

export const award = (id: string, groupId: string, over: Partial<WireAward> = {}): WireAward => ({
  id, rfqId: "r1", rfqNo: "RFQ2611100001", groupId, band: "B", equipment: false, status: "approved", reason: null, proposedBy: { id: "u1", name: "Buyer" },
  proposedAt: iso(-2), totalPaise: 4_800_000,
  lines: [{ itemId: "i9", itemName: "Hand sanitiser 500 ml", qtyBase: 300, vendorId: "v2", vendorName: "Supplier B", ratePaise: 16_000, landedPaise: 4_800_000, rank: 1 }],
  seats: [{ seat: "materials_head", holders: [{ id: "u3", name: "Head" }], signedBy: null, onBehalfOf: null, at: null, kind: null }],
  ownerSigned: false, mine: null, poIds: [], ...over,
});

export const po = (id: string, awardId: string, over: Partial<WireStoresPoRow> = {}): WireStoresPoRow => ({
  id, poNo: `PO261110000${id.slice(-1)}`, status: "draft", vendorName: "Supplier B", totalPaise: 4_800_000, tier: "head", awardId, createdAt: iso(-1),
  expectedDate: null, billedOn: null, mayApprove: false, ...over,
});

export const desk = (over: Partial<WireBuyingDesk> = {}): WireBuyingDesk => ({
  can: { buy: true, approveAward: false, owner: false }, buyNow: [], groupable: [], groups: [], rfqs: [], awards: [], pos: [], proposals: [], exceptions: [], ...over,
});

/** Three quotes on one line: A cheapest but late (out of the ranks), B L1, C L2. */
export const comparativeOf = (rfqId: string): WireComparative => {
  const totals = (landed: number) => ({ grossPaise: landed, discountPaise: 0, taxablePaise: landed, gstPaise: 0, freightPaise: 0, otherPaise: 0, beforeGstPaise: landed, landedPaise: landed });
  const s = [
    { vendorId: "v1", name: "Supplier A", late: true, wholeRank: null, deliveryDays: 12, landed: 4_560_000 },
    { vendorId: "v2", name: "Supplier B", late: false, wholeRank: 1, deliveryDays: 5, landed: 4_800_000 },
    { vendorId: "v3", name: "Supplier C", late: false, wholeRank: 2, deliveryDays: 4, landed: 5_130_000 },
  ];
  return {
    rfqId, rfqNo: "RFQ2611100001", band: "B", equipment: false, sealed: false, received: 3, invited: 3, replyBy: iso(-1), reinvite: false,
    suppliers: s.map((x) => ({
      vendorId: x.vendorId, name: x.name, quoteId: `q${x.vendorId}`, version: 1, kind: "quote" as const, late: x.late, admitted: false, technical: null,
      wholeRank: x.wholeRank, paymentTermsDays: 30, deliveryDays: x.deliveryDays, warrantyMonths: null, totals: totals(x.landed),
    })),
    lines: [{
      itemId: "i9", itemName: "Hand sanitiser 500 ml", baseUom: "bottle", qtyBase: 300,
      cells: s.map((x) => ({ vendorId: x.vendorId, ratePaise: x.landed / 300, discountPaise: 0, taxablePaise: x.landed, gstPaise: 0, freightPaise: 0, otherPaise: 0, landedPaise: x.landed, rank: x.wholeRank })),
    }],
  };
};
