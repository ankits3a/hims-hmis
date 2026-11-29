import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { PharmacyReorder } from "../pharmacy-reorder";

/**
 * ACCEPTANCE — issue #1067, spec docs/specs/1067-pharmacy-min-max-short-book.md (owner APPROVED 2026-11-29): the
 * screens' half. The reorder list carries the week's suggested levels as a preview — each row's ₹ impact and the
 * total at the top; Accept (one, or the ticked) and Reject with a reason — and the short book says "On order" with
 * the PO. The server's half is apps/core/src/modules/pharmacy/acceptance/min-max-1067.test.ts.
 */
type Reply = { status: number; body: unknown };
type Handler = Reply | ((url: URL, init?: RequestInit) => Reply);
function mockRoutes(handlers: Record<string, Handler>): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://localhost");
    const handler = handlers[`${init?.method ?? "GET"} ${url.pathname}`];
    if (handler === undefined) return new Response("{}", { status: 404 });
    const reply = typeof handler === "function" ? handler(url, init) : handler;
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }));
}
function bodies(method: string, path: string): unknown[] {
  return vi.mocked(fetch).mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === method && String(input).split("?")[0]!.endsWith(path))
    .map(([, init]) => JSON.parse(typeof init?.body === "string" ? init.body : "{}") as unknown);
}

const level = (minBase: number, reorderBase: number, maxBase: number) => ({ minBase, reorderBase, maxBase });
const row = (over: Record<string, unknown>) => ({
  id: "ls1", itemId: "i1", code: "CROC500", name: "Crocin 500 tablet", baseUom: "tablet", storeResourceId: "s-opd", storeCode: "PHARM-OPD",
  kind: "suggest", current: level(100, 150, 300), suggested: level(140, 200, 500), usePerDay: 20, sales: 90, daysInStock: 90,
  leadDays: 3, leadFrom: "item", vedClass: "E", abcClass: "B", classed: true, safetyDays: 7, coverDays: 15, packBase: 10, packUom: "strip",
  costPerBasePaise: 500, impactPaise: 60_000, ...over,
});
const preview = () => ({
  lastRun: { id: "run1", at: "2026-11-23T00:30:00.000Z", source: "weekly", itemsChecked: 42 },
  nextRunAt: "2026-11-30T00:30:00.000Z",
  totalImpactPaise: 140_000,
  rows: [
    row({}),
    row({ id: "ls2", itemId: "i2", code: "AZEE500", name: "Azee 500 tablet", current: null, suggested: level(70, 100, 250), usePerDay: 10, impactPaise: 80_000, classed: false }),
  ],
  setByHand: [
    row({ id: "ls3", itemId: "i3", code: "CALP500", name: "Calpol 500 tablet", kind: "too_few_sales", current: null, suggested: null, usePerDay: 0.2, sales: 4, impactPaise: null }),
  ],
});
const ADVICE = { asOf: "2026-11-29T06:00:00.000Z", window: { days: 30, minCoverDays: 3, targetCoverDays: 7, nearExpiryDays: 90 }, items: [], expiring: [], expiredOnShelf: [] };
const base = (extra: Record<string, Handler> = {}): Record<string, Handler> => ({
  "GET /api/auth/me": { status: 200, body: { actor: { type: "user", id: "u1" }, permissions: { hospital: ["pharmacy.dispense.place", "pharmacy.dispense.read", "materials.po.raise"], scoped: { department: {}, floor: {} } } } },
  "GET /api/pharmacy/reorder": { status: 200, body: ADVICE },
  "GET /api/pharmacy/short-book": { status: 200, body: { entries: [] } },
  "GET /api/pharmacy/reorder/levels": { status: 200, body: preview() },
  ...extra,
});

describe("#1067 — suggested levels on the reorder list", () => {
  beforeEach(() => { setToken("t"); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("spec #1067 D3: Accept sends the row (or every ticked row); Reject asks for a reason first and sends it", async () => {
    mockRoutes(base({
      "POST /api/pharmacy/reorder/levels/accept": { status: 201, body: { accepted: ["ls1"] } },
      "POST /api/pharmacy/reorder/levels/ls2/reject": { status: 201, body: { id: "ls2", status: "rejected" } },
    }));
    renderWithRouter(<PharmacyReorder />);
    const box = await screen.findByTestId("levels-suggest");
    const crocin = await within(box).findByTestId("level-CROC500-PHARM-OPD");
    await userEvent.click(within(crocin).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(bodies("POST", "/api/pharmacy/reorder/levels/accept")).toEqual([{ ids: ["ls1"] }]));

    // Tick both and accept the ticked.
    await userEvent.click(within(crocin).getByRole("checkbox"));
    await userEvent.click(within(within(box).getByTestId("level-AZEE500-PHARM-OPD")).getByRole("checkbox"));
    await userEvent.click(within(box).getByRole("button", { name: "Accept ticked (2)" }));
    await waitFor(() => expect(bodies("POST", "/api/pharmacy/reorder/levels/accept")).toEqual([{ ids: ["ls1"] }, { ids: ["ls1", "ls2"] }]));

    // Reject: nothing is sent until a reason is typed.
    const azee = within(box).getByTestId("level-AZEE500-PHARM-OPD");
    await userEvent.click(within(azee).getByRole("button", { name: "Reject" }));
    const confirm = within(azee).getByRole("button", { name: "Reject with reason" });
    expect(confirm).toBeDisabled();
    await userEvent.type(within(azee).getByRole("textbox", { name: "Why not, for Azee 500 tablet" }), "festival stock");
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    await waitFor(() => expect(bodies("POST", "/api/pharmacy/reorder/levels/ls2/reject")).toEqual([{ reason: "festival stock" }]));
  });

  it("spec #1067 D4: each row shows its ₹ impact and the top shows the total", async () => {
    mockRoutes(base());
    renderWithRouter(<PharmacyReorder />);
    const box = await screen.findByTestId("levels-suggest");
    expect(await within(box).findByTestId("levels-total")).toHaveTextContent("₹1,400.00");
    const crocin = within(box).getByTestId("level-CROC500-PHARM-OPD");
    expect(crocin).toHaveTextContent("100 / 150 / 300");
    expect(crocin).toHaveTextContent("140 / 200 / 500");
    expect(within(crocin).getByTestId("level-impact")).toHaveTextContent("₹600.00");
    expect(within(within(box).getByTestId("level-AZEE500-PHARM-OPD")).getByTestId("level-impact")).toHaveTextContent("₹800.00");
    // An item with too few sales is listed apart, with no suggestion.
    expect(within(box).getByTestId("levels-by-hand")).toHaveTextContent("Calpol 500 tablet");
    expect(within(box).getByTestId("levels-by-hand")).toHaveTextContent("Too few sales, set by hand");
    // When the week's run was, how many items it checked.
    expect(box).toHaveTextContent("42 items checked");
  });
});

describe("#1067 — the short book's closing rules on screen", () => {
  beforeEach(() => { setToken("t"); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("spec #1067 D6: an entry with a PO sent says On order with the PO, and what is still wanted after a part receipt", async () => {
    const entry = {
      id: "sb1", storeResourceId: "s-opd", storeCode: "PHARM-OPD", itemId: "i1", drugName: "Crocin 500 tablet", qtyWanted: 20, source: "desk",
      dispenseId: null, notedBy: "u1", notedAt: "2026-11-29T05:00:00.000Z", resolvedAt: null, resolvedBy: null, resolution: null, askedCount: 0,
      askedQtyBase: 0, notedByName: "Kavita Joshi", purchaseOrderId: "po1", poNo: "PO2611290001", onOrderAt: "2026-11-29T06:00:00.000Z",
      receivedBase: 10, stillWantedBase: 10, reopenedFrom: null,
    };
    mockRoutes(base({ "GET /api/pharmacy/short-book": { status: 200, body: { entries: [entry] } } }));
    renderWithRouter(<PharmacyReorder />);
    const book = await screen.findByTestId("reorder-short-book");
    const r = await within(book).findByTestId("short-sb1");
    expect(within(r).getByTestId("short-on-order-sb1")).toHaveTextContent("On order");
    expect(within(r).getByTestId("short-on-order-sb1")).toHaveTextContent("PO2611290001");
    expect(r).toHaveTextContent("10 of 20 received");
  });
});
