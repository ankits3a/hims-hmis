import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { setToken } from "../lib/api";
import { AuthProvider } from "../lib/auth";
import { router } from "../router";
import { renderWithRouter } from "../test-utils";
import { StoresBuy } from "./stores-buy";
import { award, comparativeOf, desk, group, po, pr, rfq } from "./stores-buy.fixtures";
import type { WireBuyingDesk } from "@hmis/contracts";

/**
 * STORES S5a (#1115) — Ask to buy, the HOD's approval with its budget line, bulk approval; #1154 (R4, spec item 7) — the
 * same acts on BUYING AS ONE SCREEN: one line per purchase with its step bar, chips with live counts, a drawer per
 * purchase holding that step's act, offered only to whoever the server lets take it; the two old addresses still land.
 */
type Call = { method: string; path: string; body: unknown };
type Perms = { hospital: string[]; scoped: { department: Record<string, string[]>; floor: Record<string, string[]> } };
const HOD: Perms = { hospital: [], scoped: { department: { d1: ["stores.purchase.request", "stores.indents.approve"] }, floor: {} } };

function mock(routes: Record<string, unknown | { status: number; body: unknown }>, perms: Perms = HOD): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const [path] = raw.replace(/^.*\/api/, "").split("?") as [string];
    const method = init?.method ?? "GET";
    calls.push({ method, path, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown });
    if (path === "/auth/me") return new Response(JSON.stringify({ actor: { type: "user", id: "u1" }, permissions: perms }), { status: 200 });
    const hit = routes[`${method} ${path}`];
    if (hit === undefined) return new Response(JSON.stringify(path.startsWith("/stores") ? { message: "nf" } : []), { status: path.startsWith("/stores") ? 404 : 200 });
    if (typeof hit === "object" && hit !== null && "status" in hit && "body" in hit) {
      const h = hit as { status: number; body: unknown };
      return new Response(JSON.stringify(h.body), { status: h.status, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(hit), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}

const CTX = (over: Partial<{ ownHod: boolean; bulk: boolean; buying: boolean; masters: boolean; budget: boolean; canApprove: boolean }> = {}) => ({
  departments: [{ id: "d1", code: "ICU", name: "ICU", canAsk: true, canApprove: over.canApprove ?? true, ownHod: over.ownHod ?? true, shelves: [{ id: "s1", name: "ICU shelf" }] }],
  can: { buying: over.buying ?? false, masters: over.masters ?? false, budget: over.budget ?? false, qc: false, bulk: over.bulk ?? false },
});
const BUYER_CTX = { departments: [], can: { buying: true, masters: false, budget: false, qc: false, bulk: false } };
const BUYER: Perms = { hospital: ["stores.buying.manage"], scoped: { department: {}, floor: {} } };
const posts = (calls: Call[]): string[] => calls.filter((c) => c.method === "POST").map((c) => c.path);

beforeEach(() => { setToken("t"); window.innerWidth = 1366; window.innerHeight = 768; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Stores S5a acts on the one Buying screen (spec #1115, #1154 R4)", () => {
  it("Ask to buy: + Ask to buy opens the drawer; choose from the list, the estimate fills itself, equipment asks its three answers, Send says Request sent", async () => {
    window.innerWidth = 390;
    const calls = mock({
      "GET /stores/buy/context": CTX(),
      "GET /stores/search": { items: [{ id: "i9", code: "ME-MON-0001", name: "Patient monitor", baseUom: "piece", trackMode: "tagged" }] },
      "GET /stores/purchase-requests/preview": { itemId: "i9", name: "Patient monitor", baseUom: "piece", unitEstimatePaise: 12_000_000, estimateSource: "last", equipment: true, stockItem: false },
      "POST /stores/purchase-requests": pr("p1"),
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />);
    await user.click(await screen.findByTestId("buy-new"));
    const drawer = await screen.findByTestId("buy-ask-drawer");
    await user.type(within(drawer).getByLabelText("Item"), "moni");
    await user.click(await within(drawer).findByRole("button", { name: /Patient monitor/ }));
    expect(await within(drawer).findByText("₹1,20,000 each")).toBeInTheDocument();
    expect(within(drawer).getByText("Last price")).toBeInTheDocument();
    expect(within(drawer).getByTestId("buy-send")).toBeDisabled();
    await user.type(within(drawer).getByLabelText("Why"), "Old one failed");
    await user.type(within(drawer).getByLabelText("Use per day"), "8 patients");
    await user.click(within(drawer).getByTestId("buy-send"));
    await waitFor(() => expect(within(drawer).getByRole("status")).toHaveTextContent("Request sent"));
    expect(calls.find((c) => c.method === "POST" && c.path === "/stores/purchase-requests")?.body).toEqual({
      source: "department", departmentId: "d1", shelfId: "s1", priority: "routine",
      lines: [{ itemId: "i9", qtyBase: 1, equipment: { why: "Old one failed", replacesTag: null, usePerDay: "8 patients" } }],
    });
  });

  it("a stock item is refused in words before Send", async () => {
    mock({
      "GET /stores/buy/context": CTX(),
      "GET /stores/search": { items: [{ id: "i3", code: "HK-MOP-0001", name: "Wet mop refill", baseUom: "piece", trackMode: "shelf" }] },
      "GET /stores/purchase-requests/preview": { itemId: "i3", name: "Wet mop refill", baseUom: "piece", unitEstimatePaise: 250, estimateSource: "last", equipment: false, stockItem: true },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />, "/?tab=ask");
    const drawer = await screen.findByTestId("buy-ask-drawer");
    await user.type(within(drawer).getByLabelText("Item"), "mop");
    await user.click(await within(drawer).findByRole("button", { name: /Wet mop refill/ }));
    await waitFor(() => expect(within(drawer).getByRole("status")).toHaveTextContent("Stock item, ask the store"));
  });

  it("#1154 R2 + R4: Stock's \"Ask to buy\" (`?item=`) opens the Ask drawer with that item already on the request", async () => {
    const calls = mock({
      "GET /stores/buy/context": CTX(),
      "GET /stores/purchase-requests/preview": { itemId: "i9", name: "Patient monitor", baseUom: "piece", unitEstimatePaise: 12_000_000, estimateSource: "last", equipment: true, stockItem: false },
    });
    renderWithRouter(<StoresBuy />, "/stores/buy?item=i9");
    const drawer = await screen.findByTestId("buy-ask-drawer");
    expect(await within(drawer).findByTestId("ask-line-0")).toHaveTextContent("Patient monitor");
    expect(calls.filter((c) => c.path === "/stores/purchase-requests/preview")).toHaveLength(1);
  });

  it("the HOD's ask (`?pr=` opens it): item · quantity · estimate, the band and budget in words; Approve in one tap; an over-budget ask says so", async () => {
    const calls = mock({
      "GET /stores/buy/context": CTX(),
      "GET /stores/purchase-requests/to-approve": { requests: [pr("p1"), pr("p2", { budget: { month: "2026-11", pct: 125, over: true, noBudget: false }, band: "B", split: { prIds: ["p1", "p2"], prNos: ["MPR2611100001", "MPR2611100002"] } })] },
      "GET /stores/purchase-requests/mine": { requests: [] },
      "POST /stores/purchase-requests/p1/approve": pr("p1", { status: "approved" }),
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />, "/?pr=p1");
    const first = await screen.findByTestId("buy-drawer");
    for (const w of ["Wheelchair", "× 2", "₹16,000", "One quote", "Budget 82% used"]) expect(within(first).getByText(w)).toBeInTheDocument();
    await user.click(within(screen.getByTestId("buy-row-ask:p2")).getByRole("button", { name: /Wheelchair/ }));
    const second = await screen.findByTestId("buy-drawer");
    await waitFor(() => expect(within(second).getByText("Three quotes")).toBeInTheDocument());
    for (const w of ["Split?", "Over budget"]) expect(within(second).getByText(w)).toBeInTheDocument();
    await user.click(within(screen.getByTestId("buy-row-ask:p1")).getByRole("button", { name: /Wheelchair/ }));
    await user.click(within(await screen.findByTestId("buy-drawer")).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(within(screen.getByTestId("buy-drawer")).getByTestId("drawer-note")).toHaveTextContent("Approved"));
    expect(posts(calls)).toEqual(["/stores/purchase-requests/p1/approve"]);
  });

  it("bulk: the materials head ticks two asks and Approve all sends both in one call", async () => {
    const calls = mock({
      "GET /stores/buy/context": CTX({ bulk: true }),
      "GET /stores/purchase-requests/to-approve": { requests: [pr("p1"), pr("p2")] },
      "GET /stores/purchase-requests/mine": { requests: [] },
      "POST /stores/purchase-requests/bulk-approve": { requests: [pr("p1", { status: "approved" }), pr("p2", { status: "approved" })] },
    });
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />);
    await user.click(within(await screen.findByTestId("buy-row-ask:p1")).getByRole("checkbox"));
    await user.click(within(screen.getByTestId("buy-row-ask:p2")).getByRole("checkbox"));
    expect(screen.getByTestId("buy-bulk")).toHaveTextContent("2 selected");
    await user.click(screen.getByTestId("buy-approve-all"));
    await waitFor(() => expect(screen.getByTestId("buy-rail")).toHaveTextContent("2 approved"));
    expect(calls.find((c) => c.path === "/stores/purchase-requests/bulk-approve")?.body).toEqual({ ids: ["p1", "p2"] });
  });

  it("the asker (no approval grant) sees their own ask waiting, and no Approve", async () => {
    const calls = mock({
      "GET /stores/buy/context": CTX({ canApprove: false, ownHod: false }),
      "GET /stores/purchase-requests/mine": { requests: [pr("p1")] },
    }, { hospital: [], scoped: { department: { d1: ["stores.purchase.request"] }, floor: {} } });
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />);
    expect(await screen.findByTestId("next-ask:p1")).toHaveTextContent("Waiting approval");
    await user.click(within(screen.getByTestId("buy-row-ask:p1")).getByRole("button", { name: /Wheelchair/ }));
    const drawer = await screen.findByTestId("buy-drawer");
    expect(within(drawer).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(calls.some((c) => c.path === "/stores/purchase-requests/to-approve")).toBe(false);
  });
});

/** The buyer's purchases at every step (one each), as the desk read returns them. */
function buyerDesk(over: Partial<WireBuyingDesk> = {}): WireBuyingDesk {
  return desk({
    groups: [
      group("g1", { band: "A", estimatePaise: 900_000 }),
      group("g2", { rfqId: "r2" }),
      group("g3", { rfqId: "r3", awardId: "a3" }),
      group("g4", { rfqId: "r4", awardId: "a4" }),
      group("g5", { rfqId: "r5", awardId: "a5" }),
    ],
    rfqs: [rfq("r2", "g2"), rfq("r3", "g3"), rfq("r4", "g4"), rfq("r5", "g5")],
    awards: [award("a3", "g3"), award("a4", "g4", { status: "proposed", mine: { seat: "materials_head", canSign: true } }), award("a5", "g5")],
    pos: [po("po5", "a5", { status: "pending_approval", mayApprove: false })],
    ...over,
  });
}

describe("Buying as one screen (spec #1154 R4): the list, its step bar and chips", () => {
  it("one line per purchase, a step bar of seven with the steps done in pine and the step being worked on in gold; chips count", async () => {
    mock({ "GET /stores/buy/context": BUYER_CTX, "GET /stores/purchase-requests/mine": { requests: [pr("p9", { status: "declined", department: null })] }, "GET /stores/buying/desk": buyerDesk() }, BUYER);
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />);
    expect(await screen.findByRole("heading", { level: 1, name: "Buying" })).toBeInTheDocument();
    expect(screen.getByText("Every purchase on one line, from asking to paying")).toBeInTheDocument();
    // Needs me is the first chip shown when it is not empty: the quote to get, the supplier to choose, the order to make, the choice to approve.
    const needs = await screen.findByTestId("chip-needsMe");
    await waitFor(() => expect(needs).toHaveTextContent("Needs me 4"));
    expect(needs).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("chip-all")).toHaveTextContent("All 6");
    expect(screen.getByTestId("chip-ready")).toHaveTextContent("Ready to choose 1");
    expect(screen.getByTestId("chip-ordered")).toHaveTextContent("Ordered 0");
    const states = (key: string): string[] => [...screen.getByTestId(`steps-${key}`).querySelectorAll("i")].map((i) => i.getAttribute("data-state") ?? "");
    expect(states("group:g2")).toEqual(["done", "done", "done", "now", "todo", "todo", "todo"]);
    expect(screen.getByTestId("next-group:g2")).toHaveTextContent("Choose supplier");
    expect(screen.getByTestId("next-group:g3")).toHaveTextContent("Make the order");
    expect(screen.getByTestId("next-group:g4")).toHaveTextContent("Approve choice");
    expect(screen.getByTestId("next-group:g1")).toHaveTextContent("Get a quote");
    expect(screen.getByTestId("buy-row-group:g2")).toHaveTextContent("Hand sanitiser 500 ml × 300");
    expect(screen.getByTestId("buy-row-group:g2")).toHaveTextContent("ICU · ₹48,000");
    await user.click(screen.getByTestId("chip-all"));
    expect(states("ask:p9")).toEqual(["done", "refused", "todo", "todo", "todo", "todo", "todo"]);
    expect(states("group:g5")).toEqual(["done", "done", "done", "done", "now", "todo", "todo"]);
    expect(screen.getByTestId("next-group:g5")).toHaveTextContent("Waiting approval");
    // Search first: the box filters the list and the counts.
    await user.type(screen.getByLabelText("Item, department, supplier or number"), "nothing like this");
    expect(screen.getByTestId("chip-all")).toHaveTextContent("All 0");
    expect(screen.getByText("No purchase matches")).toBeInTheDocument();
  });
});

describe("the drawer holds the step's act, for whoever may take it (spec #1154 R4)", () => {
  it("ready to choose: the quotes side by side with the suggestion and its reason; Choose sends the S5 proposal; another supplier needs a reason", async () => {
    const calls = mock({
      "GET /stores/buy/context": BUYER_CTX, "GET /stores/purchase-requests/mine": { requests: [] }, "GET /stores/buying/desk": buyerDesk(),
      "GET /stores/rfqs/r2/comparative": comparativeOf("r2"),
      "GET /stores/suppliers/v2/scorecard": { vendorId: "v2", name: "Supplier B", quarter: "Q3", from: "", to: "", onTime: { num: 9, den: 10 }, fill: { num: 1, den: 1 }, rejected: { num: 0, den: 1 }, priceDriftBps: null, rfqResponse: { num: 1, den: 1 }, score: 1 },
      "POST /stores/awards": award("a2", "g2", { status: "proposed" }),
    }, BUYER);
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />);
    await user.click(within(await screen.findByTestId("buy-row-group:g2")).getByRole("button", { name: /Hand sanitiser/ }));
    const drawer = await screen.findByTestId("buy-drawer");
    expect(within(drawer).getByTestId("drawer-pill")).toHaveTextContent("3 quotes in · ready to choose");
    const quotes = await within(drawer).findByTestId("buy-quotes");
    expect(within(quotes).getByText("Last paid ₹158 per bottle")).toBeInTheDocument();
    expect(within(quotes).getByTestId("quote-v2")).toHaveAttribute("aria-checked", "true");
    expect(within(quotes).getByTestId("quote-v2")).toHaveTextContent("Supplier BSuggested₹1605L1");
    expect(within(quotes).getByTestId("quote-v1")).toHaveTextContent("Quote came after the reply-by date");
    expect(within(quotes).getByTestId("quote-v1")).toBeDisabled();
    await waitFor(() => expect(within(quotes).getByTestId("buy-why")).toHaveTextContent("Why the agent suggests Supplier B · lowest total of the 2 quotes that count; delivers in 5 days; on time on 9 of 10 past orders."));
    expect(within(drawer).getByTestId("buy-rule")).toHaveTextContent("₹25,000 to ₹5 lakh: three quotes and this comparison.");
    // Another supplier: a reason first.
    await user.click(within(quotes).getByTestId("quote-v3"));
    const choose = within(drawer).getByTestId("buy-choose");
    expect(choose).toHaveTextContent("Choose Supplier C");
    expect(choose).toBeDisabled();
    await user.type(within(quotes).getByLabelText("Why not Supplier B?"), "Needed in 4 days");
    await user.click(choose);
    await waitFor(() => expect(posts(calls)).toEqual(["/stores/awards"]));
    expect(calls.find((c) => c.path === "/stores/awards")?.body).toEqual({ rfqId: "r2", vendorId: "v3", reason: "Needed in 4 days" });
  });

  it("who may choose: a reader the desk does not call the buyer sees the quotes but no Choose, and cannot pick one", async () => {
    mock({
      "GET /stores/buy/context": BUYER_CTX, "GET /stores/purchase-requests/mine": { requests: [] },
      "GET /stores/buying/desk": buyerDesk({ can: { buy: false, approveAward: false, owner: false } }), "GET /stores/rfqs/r2/comparative": comparativeOf("r2"),
    }, BUYER);
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />);
    await user.click(await screen.findByTestId("chip-ready"));
    await user.click(within(await screen.findByTestId("buy-row-group:g2")).getByRole("button", { name: /Hand sanitiser/ }));
    const quotes = await within(await screen.findByTestId("buy-drawer")).findByTestId("buy-quotes");
    expect(within(quotes).getByTestId("quote-v3")).toBeDisabled();
    expect(screen.queryByTestId("buy-choose")).toBeNull();
  });

  it("who may approve: the choice's seat holder approves it in the drawer; the order's tier holder approves the PO; anyone else waits", async () => {
    const calls = mock({
      "GET /stores/buy/context": BUYER_CTX, "GET /stores/purchase-requests/mine": { requests: [] }, "GET /stores/buying/desk": buyerDesk(),
      "GET /stores/awards/a4": award("a4", "g4", { status: "proposed", mine: { seat: "materials_head", canSign: true } }),
      "POST /stores/awards/a4/approve": award("a4", "g4"),
    }, BUYER);
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />);
    await user.click(within(await screen.findByTestId("buy-row-group:g4")).getByRole("button", { name: /Hand sanitiser/ }));
    const sheet = await within(await screen.findByTestId("buy-drawer")).findByTestId("approve-sheet");
    await user.click(within(sheet).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posts(calls)).toEqual(["/stores/awards/a4/approve"]));
    // The order waiting for the materials head: this reader does not hold the tier, so no Approve.
    await user.click(screen.getByTestId("chip-all"));
    await user.click(within(screen.getByTestId("buy-row-group:g5")).getByRole("button", { name: /Hand sanitiser/ }));
    const waiting = await screen.findByTestId("buy-drawer");
    expect(within(waiting).getByText("Waiting for Materials head to approve the purchase order (PO).")).toBeInTheDocument();
    expect(within(waiting).queryByTestId("approve-sheet")).toBeNull();
  });

  it("the order's tier holder sees the PO sheet and approves in one tap", async () => {
    const calls = mock({
      "GET /stores/buy/context": BUYER_CTX, "GET /stores/purchase-requests/mine": { requests: [] },
      "GET /stores/buying/desk": buyerDesk({ pos: [po("po5", "a5", { status: "pending_approval", mayApprove: true })] }),
      "GET /stores/buying/pos/po5": { poId: "po5", poNo: "PO2611100005", status: "pending_approval", tier: "head", totalPaise: 4_800_000, vendorName: "Supplier B", band: "B", rank: 1, reason: null, awardId: "a5", awardStatus: "approved", canApprove: true, canApproveBoth: false },
      "POST /stores/buying/pos/po5/approve": { poId: "po5", poNo: "PO2611100005", status: "approved", tier: "head", totalPaise: 4_800_000, vendorName: "Supplier B", band: "B", rank: 1, reason: null, awardId: "a5", awardStatus: "approved", canApprove: false, canApproveBoth: false },
    }, BUYER);
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />);
    expect(await screen.findByTestId("next-group:g5")).toHaveTextContent("Approve the order");
    await user.click(within(screen.getByTestId("buy-row-group:g5")).getByRole("button", { name: /Hand sanitiser/ }));
    const sheet = await within(await screen.findByTestId("buy-drawer")).findByTestId("approve-sheet");
    await user.click(within(sheet).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posts(calls)).toEqual(["/stores/buying/pos/po5/approve"]));
  });

  it("each later step's one act is the S5 intent: make the order, send it for approval, send it to the supplier, start buying an ask", async () => {
    const row = { prId: "p7", prNo: "MPR2611100007", priority: "urgent" as const, department: null, band: "A" as const, estimatePaise: 900_000, status: "approved" as const,
      lines: [{ prId: "p7", lineIdx: 0, itemId: "i1", itemName: "Bin liner 20 L", qtyBase: 600, baseUom: "piece", estimatePaise: 900_000, groupId: null }] };
    const calls = mock({
      "GET /stores/buy/context": BUYER_CTX, "GET /stores/purchase-requests/mine": { requests: [] },
      "GET /stores/buying/desk": desk({
        groupable: [row],
        groups: [group("g3", { rfqId: "r3", awardId: "a3" }), group("g6", { rfqId: "r6", awardId: "a6" }), group("g7", { rfqId: "r7", awardId: "a7" })],
        rfqs: [rfq("r3", "g3"), rfq("r6", "g6"), rfq("r7", "g7")], awards: [award("a3", "g3"), award("a6", "g6"), award("a7", "g7")],
        pos: [po("po6", "a6"), po("po7", "a7", { status: "approved" })],
      }),
      "POST /stores/awards/a3/po": {}, "POST /stores/buying/pos/po6/submit": {}, "POST /stores/buying/pos/po7/send": {},
      "POST /stores/buying/groups": group("g9"),
    }, BUYER);
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />);
    const open = async (key: string, name: RegExp): Promise<HTMLElement> => {
      await user.click(within(await screen.findByTestId(`buy-row-${key}`)).getByRole("button", { name }));
      return screen.findByTestId("buy-drawer");
    };
    await user.click(within(await open("group:g3", /Hand sanitiser/)).getByTestId("buy-make-order"));
    await user.click(within(await open("group:g6", /Hand sanitiser/)).getByTestId("buy-submit-order"));
    await user.click(within(await open("group:g7", /Hand sanitiser/)).getByTestId("buy-send-order"));
    await user.click(within(await open("ask:p7", /Bin liner/)).getByTestId("buy-start"));
    await waitFor(() => expect(posts(calls)).toEqual(["/stores/awards/a3/po", "/stores/buying/pos/po6/submit", "/stores/buying/pos/po7/send", "/stores/buying/groups"]));
    expect(calls.find((c) => c.path === "/stores/buying/groups")?.body).toEqual({ lines: [{ prId: "p7", lineIdx: 0 }] });
  });

  it("More holds Budgets, Suppliers, Quality check and the desk by step (its six tabs); `?tab=` of an old link opens its view", async () => {
    mock({
      "GET /stores/buy/context": { ...BUYER_CTX, can: { ...BUYER_CTX.can, budget: true } }, "GET /stores/purchase-requests/mine": { requests: [] }, "GET /stores/buying/desk": desk(),
      "GET /stores/budgets/month": { departments: [] }, "GET /stores/budgets/over": { month: "2026-12", departments: [] }, "GET /stores/suppliers": { suppliers: [] },
    }, BUYER);
    const user = userEvent.setup();
    renderWithRouter(<StoresBuy />, "/?tab=budgets");
    expect(await screen.findByTestId("buy-view-budgets")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /Back to buying/ }));
    await user.click(await screen.findByTestId("buy-more"));
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Budgets", "Suppliers", "Buying, step by step"]);
    await user.click(screen.getByRole("menuitem", { name: "Buying, step by step" }));
    const tabs = await within(await screen.findByTestId("buy-view-desk")).findByRole("tablist");
    expect(within(tabs).getAllByRole("tab").map((x) => x.textContent)).toEqual(["Buy now", "Grouping", "RFQs", "Comparisons", "Awards", "POs"]);
  });
});

describe("the old addresses land on the one screen (spec #1154 R4)", () => {
  /** The app's own router; the address is then visited by the router itself, so the forwarding route runs (the router is shared by every test file). */
  async function renderApp(path: string): Promise<void> {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider><RouterProvider router={router} history={createMemoryHistory({ initialEntries: [path] })} /></AuthProvider>
      </QueryClientProvider>,
    );
    await act(async () => { await router.navigate({ href: path }); });
  }

  it("a notice's /stores/buying?award= opens the choice to approve on /stores/buy, in one tap", async () => {
    const calls = mock({
      "GET /stores/buy/context": { departments: [], can: { buying: false, masters: false, budget: false, qc: false, bulk: false } },
      "GET /stores/buying/desk": desk({ can: { buy: false, approveAward: true, owner: true }, awards: [award("a1", "g1", { status: "proposed", band: "C", mine: { seat: "owner", canSign: true } })] }),
      "GET /stores/awards/a1": award("a1", "g1", { status: "proposed", band: "C", mine: { seat: "owner", canSign: true } }),
      "POST /stores/awards/a1/approve": award("a1", "g1", { band: "C" }),
    }, { hospital: ["stores.award.sign"], scoped: { department: {}, floor: {} } });
    const user = userEvent.setup();
    await renderApp("/stores/buying?award=a1");
    await waitFor(() => expect(router.state.location.href).toBe("/stores/buy?award=a1"));
    // Once the reads are in, the drawer is the purchase that holds the choice (its row is on the list too).
    const sheet = await within(await screen.findByTestId("buy-drawer")).findByTestId("approve-sheet");
    expect(screen.getByTestId("next-award:a1")).toHaveTextContent("Approve choice");
    await user.click(within(sheet).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posts(calls)).toEqual(["/stores/awards/a1/approve"]));
  });

  it("/stores/buying alone lands on Buying; a desk tab lands on its chip", async () => {
    mock({ "GET /stores/buy/context": BUYER_CTX, "GET /stores/purchase-requests/mine": { requests: [] }, "GET /stores/buying/desk": buyerDesk() }, BUYER);
    await renderApp("/stores/buying?tab=comparisons");
    await waitFor(() => expect(router.state.location.href).toBe("/stores/buy?chip=ready"));
    await waitFor(() => expect(screen.getByTestId("chip-ready")).toHaveAttribute("aria-pressed", "true"));
    expect(await screen.findByTestId("buy-row-group:g2")).toBeInTheDocument();
    expect(screen.queryByTestId("buy-row-group:g3")).toBeNull();
  });
});
