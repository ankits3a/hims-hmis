import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { setToken } from "../../lib/api";
import i18next from "../../lib/i18n";
import { renderWithRouter } from "../../test-utils";
import { StoresCounts } from "../stores-counts";
import { StoresGoodsIn } from "../stores-goods-in";
import type { WireGoodsIn, WireStoresCounts } from "@hmis/contracts";

/**
 * ACCEPTANCE — issue #1154, spec docs/specs/1154-stores-redesign.md (owner APPROVED 2026-12-10), slice R3: the screens'
 * half of D4. "Receive goods and Counts offer the central store and never a pharmacy store." Each screen offers the
 * places the Stores read names (`/stores/goods-in`, `/stores/counts`), never pharmacy's store list (`/materials/stores`),
 * and writes through the Stores routes that refuse any other place. The server half (and pharmacy behaving as before):
 * apps/core/src/modules/stores/acceptance/stores-redesign-d4-1154.test.ts.
 */
const CENTRAL = { id: "gen-main", code: "GEN-MAIN", name: "Central store", kind: "central" as const };
const NIGHT = { id: "gen-night", code: "GEN-NIGHT", name: "Night store", kind: "night" as const };
const GOODS: WireGoodsIn = {
  places: [CENTRAL],
  suppliers: [{ id: "v1", code: "V-SANJ", name: "Sanjivani Hygiene Supplies" }],
  orders: [{
    id: "po1", poNo: "PO2612070042", vendorId: "v1", vendorName: "Sanjivani Hygiene Supplies", storeId: "gen-main", expectedDate: null,
    lines: [
      { itemId: "bag", itemCode: "HK-BAG", itemName: "Biomedical waste bag, yellow", baseUom: "piece", orderedBase: 500, unitCostPaise: 1300, dated: false, lastCostPaise: 1300 },
      { itemId: "san", itemCode: "HK-SAN", itemName: "Hand sanitiser 500 ml", baseUom: "bottle", orderedBase: 60, unitCostPaise: 16_800, dated: true, lastCostPaise: 16_800 },
    ],
  }],
  grns: [], may: { capture: true, sign: false }, twoPerson: false,
};
const COUNTS: WireStoresCounts = { places: [CENTRAL, NIGHT], counts: [], mine: [], may: { start: true, count: true } };

const calls: { method: string; path: string; body: unknown }[] = [];
function mock(): void {
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const method = init?.method ?? "GET";
    calls.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) as unknown : null });
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") {
      return json({ actor: { type: "user", id: "keeper" }, permissions: { hospital: ["materials.grn.capture", "materials.counts.manage", "materials.counts.perform", "materials.stock.issue"], scoped: { department: {}, floor: {} } } });
    }
    if (path === "/stores/goods-in" && method === "GET") return json(GOODS);
    if (path === "/stores/goods-in" && method === "POST") return json({ grnId: "g1", grnNo: "GRN2612070001" });
    if (path === "/stores/counts" && method === "GET") return json(COUNTS);
    if (path === "/stores/counts" && method === "POST") {
      return json({ id: "c1", storeId: "gen-main", storeCode: "GEN-MAIN", storeName: "Central store", status: "counting", counter: { id: "u9", name: "Counter" }, scheduledBy: "keeper", frozenAt: "2026-12-07T05:00:00.000Z", countedAt: null, submittedAt: null, closedAt: null, closeNote: null, cancelReason: null, recountOf: null });
    }
    if (path === "/materials/stores") return json({ stores: [{ id: "pharm", code: "MAIN", name: "Pharmacy main store" }] });
    return new Response("{}", { status: 404 });
  }));
}

beforeEach(() => { setToken("t"); window.innerWidth = 1366; window.localStorage.clear(); mock(); });
afterEach(async () => { vi.unstubAllGlobals(); await act(async () => { await i18next.changeLanguage("en"); }); });

describe("Receive goods and Counts inside Stores (spec #1154)", () => {
  it("spec #1154 D4: Receive goods and Counts offer the central store and never a pharmacy store", async () => {
    // ── Receive goods: "into Central store", the one place offered; the order fills in; the receipt names that place.
    const view = renderWithRouter(<StoresGoodsIn />);
    expect(await screen.findByRole("heading", { level: 1, name: "Receive goods" })).toBeInTheDocument();
    expect(await screen.findByText("into Central store")).toBeInTheDocument();
    expect((screen.getByTestId("goods-into") as HTMLInputElement).value).toBe("Central store");
    expect(document.body).not.toHaveTextContent("Pharmacy main store");
    fireEvent.change(screen.getByTestId("goods-supplier"), { target: { value: "v1" } });
    fireEvent.change(screen.getByTestId("goods-order"), { target: { value: "po1" } });
    expect(await screen.findByText("filled in ✓")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("goods-note"), { target: { value: "DC/1187" } });
    const bag = screen.getByTestId("goods-line-bag");
    const san = screen.getByTestId("goods-line-san");
    fireEvent.change(within(bag).getByTestId("goods-counted"), { target: { value: "500" } });
    fireEvent.click(within(bag).getByTestId("goods-check"));
    fireEvent.change(within(san).getByTestId("goods-counted"), { target: { value: "50" } });
    fireEvent.change(within(san).getByTestId("goods-expiry"), { target: { value: "03-2028" } });
    fireEvent.change(within(san).getByTestId("goods-batch"), { target: { value: "B2231" } });
    fireEvent.click(within(san).getByTestId("goods-check"));
    // The short is said in a sentence, before anything is saved.
    expect(screen.getByTestId("goods-notes")).toHaveTextContent("Hand sanitiser 500 ml: ordered 60, you counted 50. The 10 short stay open on the order.");
    const receive = screen.getByTestId("goods-receive");
    expect(receive).toHaveTextContent("Receive into Central store");
    await waitFor(() => expect(receive).toBeEnabled());
    fireEvent.click(receive);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/stores/goods-in")).toBe(true));
    expect(calls.find((c) => c.method === "POST" && c.path === "/stores/goods-in")!.body).toMatchObject({
      storeId: "gen-main", vendorId: "v1", purchaseOrderId: "po1", challanNo: "DC/1187",
      lines: [
        { itemId: "bag", uom: "piece", qtyInUom: 500, unitCostPaise: 1300, batchNo: null, expiryDate: null },
        { itemId: "san", uom: "bottle", qtyInUom: 50, unitCostPaise: 16_800, batchNo: "B2231", expiryDate: "2028-03-31" },
      ],
    });
    view.unmount();

    // ── Counts: the central store and the Stores places offered; "Count the store" starts it through the Stores route.
    renderWithRouter(<StoresCounts />);
    const place = await screen.findByTestId("count-place");
    expect(within(place).getAllByRole("option").map((o) => o.textContent)).toEqual(["Central store", "Night store"]);
    fireEvent.click(screen.getByTestId("count-start"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/stores/counts")).toBe(true));
    expect(calls.find((c) => c.method === "POST" && c.path === "/stores/counts")!.body).toEqual({ storeId: "gen-main" });

    // Never pharmacy's list of stores, and never a count or a delivery written through pharmacy's routes.
    expect(calls.filter((c) => c.path === "/materials/stores" || (c.method === "POST" && (c.path === "/materials/grns" || c.path === "/materials/counts")))).toEqual([]);
  });
});
