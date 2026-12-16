import { buildPurchases, chipCounts, dots, findPurchase, inChip, matches } from "./stores-buy-model";
import { award, desk, group, istDayOffset, po, pr, rfq } from "./stores-buy.fixtures";
import type { Purchase } from "./stores-buy-model";
import type { WireBuyingDesk } from "@hmis/contracts";

/**
 * #1154 (R4, spec item 7) — one line per purchase through seven steps. Each case is one state the engine can be in; the
 * line must say how many steps are done, which act or wait is next, and whether it needs this reader. The S5 reads are
 * the only input: nothing here is a new record.
 */
const now = new Date();
const one = (d: WireBuyingDesk, extra: { toApprove?: ReturnType<typeof pr>[]; mine?: ReturnType<typeof pr>[] } = {}): Purchase[] =>
  buildPurchases({ toApprove: extra.toApprove ?? [], mine: extra.mine ?? [], desk: d, now });
const state = (p: Purchase | undefined): [number, string, boolean] => [p?.done ?? -1, p?.next ?? "", p?.needsMe ?? false];

describe("the step a purchase is on (spec #1154 item 7)", () => {
  it("an ask: to approve (needs the approver), waiting, declined (red at Approved), approved and with the buyer", () => {
    const list = buildPurchases({
      toApprove: [pr("p1")], desk: null, now,
      mine: [pr("p2"), pr("p3", { status: "declined" }), pr("p4", { status: "approved" }), pr("p1")],
    });
    expect(list.map((p) => [p.key, ...state(p)])).toEqual([
      ["ask:p1", 1, "approve", true], ["ask:p2", 1, "waitApproval", false], ["ask:p3", 1, "declined", false], ["ask:p4", 2, "withBuyer", false],
    ]);
    expect(dots(list.find((p) => p.key === "ask:p3")!)).toEqual(["done", "refused", "todo", "todo", "todo", "todo", "todo"]);
    expect(dots(list[0]!)).toEqual(["done", "now", "todo", "todo", "todo", "todo", "todo"]);
  });

  it("approved and not yet bought: Start buying, for the buyer only", () => {
    const row = { prId: "p5", prNo: "MPR2611100005", priority: "urgent" as const, department: null, band: "A" as const, estimatePaise: 900_000, status: "approved" as const,
      lines: [{ prId: "p5", lineIdx: 0, itemId: "i1", itemName: "Bin liner", qtyBase: 600, baseUom: "piece", estimatePaise: 900_000, groupId: null }] };
    expect(state(one(desk({ groupable: [row] }))[0])).toEqual([2, "start", true]);
    expect(state(one(desk({ can: { buy: false, approveAward: false, owner: false }, groupable: [row] }))[0])).toEqual([2, "start", false]);
  });

  it("a group: one quote to get (band A), quotes to ask for (B), on a rate contract it is ready to choose", () => {
    expect(state(one(desk({ groups: [group("g1", { band: "A" })] }))[0])).toEqual([2, "getQuote", true]);
    expect(state(one(desk({ groups: [group("g1", { band: "A", quotes: 1 })] }))[0])).toEqual([3, "choose", true]);
    const onContract = group("g1", { band: "A" });
    onContract.lines = onContract.lines.map((l) => ({ ...l, estimateSource: "contract" as const }));
    expect(state(one(desk({ groups: [onContract] }))[0])).toEqual([3, "choose", true]);
    expect(state(one(desk({ groups: [group("g1")] }))[0])).toEqual([2, "askQuotes", true]);
  });

  it("a quote request: drafted (send it), out and sealed (wait), open with quotes (choose)", () => {
    const g = group("g1", { rfqId: "r1" });
    expect(state(one(desk({ groups: [g], rfqs: [rfq("r1", "g1", { status: "drafted", sent: null, received: 0 })] }))[0])).toEqual([2, "sendQuotes", true]);
    const sealed = one(desk({ groups: [g], rfqs: [rfq("r1", "g1", { replyBy: new Date(Date.now() + 86_400_000).toISOString(), received: 2 })] }))[0]!;
    expect(state(sealed)).toEqual([2, "quotesOut", false]);
    expect([sealed.quotesIn, sealed.invited, sealed.sealed]).toEqual([2, 3, true]);
    expect(state(one(desk({ groups: [g], rfqs: [rfq("r1", "g1")] }))[0])).toEqual([3, "choose", true]);
  });

  it("the choice: waiting for its seat, or the reader's to approve; approved with no order yet: make the order", () => {
    const g = group("g1", { rfqId: "r1", awardId: "a1" });
    const base = { groups: [g], rfqs: [rfq("r1", "g1")] };
    expect(state(one(desk({ ...base, awards: [award("a1", "g1", { status: "proposed" })] }))[0])).toEqual([3, "waitChoice", false]);
    expect(state(one(desk({ ...base, awards: [award("a1", "g1", { status: "proposed", mine: { seat: "materials_head", canSign: true } })] }))[0])).toEqual([3, "approveChoice", true]);
    expect(state(one(desk({ ...base, awards: [award("a1", "g1")] }))[0])).toEqual([4, "makeOrder", true]);
  });

  it("the order: send for approval, the approver's (mayApprove) or a wait, send to supplier, receiving, late, to bill, done", () => {
    const g = group("g1", { rfqId: "r1", awardId: "a1" });
    const at = (pos: ReturnType<typeof po>[]): Purchase => one(desk({ groups: [g], rfqs: [rfq("r1", "g1")], awards: [award("a1", "g1")], pos }))[0]!;
    expect(state(at([po("po1", "a1")]))).toEqual([4, "submitOrder", true]);
    expect(state(at([po("po1", "a1", { status: "pending_approval" })]))).toEqual([4, "waitOrder", false]);
    expect(state(at([po("po1", "a1", { status: "pending_approval", mayApprove: true })]))).toEqual([4, "approveOrder", true]);
    expect(state(at([po("po1", "a1", { status: "approved" })]))).toEqual([4, "sendOrder", true]);
    expect(state(at([po("po1", "a1", { status: "sent", expectedDate: istDayOffset(3) })]))).toEqual([5, "receiving", false]);
    const late = at([po("po1", "a1", { status: "sent", expectedDate: istDayOffset(-2) })]);
    expect([...state(late), late.lateDays]).toEqual([5, "late", false, 2]);
    expect(state(at([po("po1", "a1", { status: "received" })]))).toEqual([6, "toBill", false]);
    const billed = at([po("po1", "a1", { status: "received", billedOn: istDayOffset(0) })]);
    expect([...state(billed), billed.billedOn]).toEqual([7, "done", false, istDayOffset(0)]);
    expect(dots(billed)).toEqual(Array(7).fill("done"));
    // A cancelled order is no order.
    expect(state(at([po("po0", "a1", { status: "cancelled" }), po("po1", "a1", { status: "approved" })]))).toEqual([4, "sendOrder", true]);
  });

  it("a committee member or the owner (no groups) sees the choice waiting for them", () => {
    const d = desk({ can: { buy: false, approveAward: true, owner: true }, awards: [award("a1", "g1", { status: "proposed", band: "C", mine: { seat: "owner", canSign: true } })] });
    const list = one(d);
    expect(list.map((p) => [p.key, ...state(p)])).toEqual([["award:a1", 3, "approveChoice", true]]);
    expect(findPurchase(list, { award: "a1" })?.key).toBe("award:a1");
  });
});

describe("chips, search and old links", () => {
  const g = (id: string) => group(id, { rfqId: `r${id}`, awardId: `a${id}` });
  const d = desk({
    groups: [group("g1"), group("g2", { rfqId: "r2" }), group("g3", { rfqId: "r3" }), g("g4"), g("g5"), g("g6")],
    rfqs: [
      rfq("r2", "g2", { replyBy: new Date(Date.now() + 86_400_000).toISOString(), received: 1 }), rfq("r3", "g3"),
      rfq("rg4", "g4"), rfq("rg5", "g5"), rfq("rg6", "g6"),
    ],
    awards: [award("ag4", "g4"), award("ag5", "g5"), award("ag6", "g6")],
    pos: [
      po("po4", "ag4", { status: "sent", expectedDate: istDayOffset(-1), vendorName: "Medline" }), po("po5", "ag5", { status: "sent", expectedDate: istDayOffset(2) }),
      po("po6", "ag6", { status: "received", billedOn: istDayOffset(0) }),
    ],
  });
  const list = buildPurchases({ toApprove: [pr("p1")], mine: [pr("p2", { status: "declined" })], desk: d, now });

  it("each chip counts what it shows", () => {
    expect(chipCounts(list, now)).toEqual({ all: 8, needsMe: 3, asked: 1, quotesOut: 1, ready: 1, ordered: 2, late: 1, billed: 1 });
    expect(list.filter((p) => inChip(p, "late", now)).map((p) => p.key)).toEqual(["group:g4"]);
  });

  it("search reads items, departments, ask numbers (last 4), suppliers and order numbers", () => {
    expect(list.filter((p) => matches(p, "medline")).map((p) => p.key)).toEqual(["group:g4"]);
    expect(list.filter((p) => matches(p, "0001")).map((p) => p.key)).toEqual(["ask:p1"]);
    expect(list.filter((p) => matches(p, "po2611100005")).map((p) => p.key)).toEqual(["group:g5"]);
    expect(list.filter((p) => matches(p, "wheelchair icu")).map((p) => p.key).sort()).toEqual(["ask:p1", "ask:p2"]);
  });

  it("an old link finds the purchase holding its ask, its choice or its order", () => {
    expect(findPurchase(list, { pr: "p-g3" })?.key).toBe("group:g3");
    expect(findPurchase(list, { award: "ag5" })?.key).toBe("group:g5");
    expect(findPurchase(list, { po: "po6" })?.key).toBe("group:g6");
    expect(findPurchase(list, { po: "nope" })).toBeUndefined();
  });
});
