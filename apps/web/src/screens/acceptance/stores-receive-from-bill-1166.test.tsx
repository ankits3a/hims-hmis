import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { setToken } from "../../lib/api";
import i18next from "../../lib/i18n";
import { renderWithRouter } from "../../test-utils";
import { StoresGoodsIn } from "../stores-goods-in";
import type { WireBillRead, WireDocLine, WireGoodsIn } from "@hmis/contracts";

/**
 * ACCEPTANCE — issue #1166, spec docs/specs/1166-stores-receive-from-bill.md (owner APPROVED 2026-12-16, decision 0110):
 * the screen's half. D2 (the reader never fills Counted; "Same as bill" fills one line; "All match the bill" shows every
 * line and quantity before it confirms them), D6 (with photo reading off, one line says so and typed entry still saves)
 * and D7 (the strip and the review lines at 1366 and 390, English and Hindi, touch targets at least 44 px). The server
 * half: apps/core/src/modules/stores/acceptance/stores-receive-from-bill-1166.test.ts.
 *
 * The bill comes in as the supplier's sheet (read in the browser): jsdom draws no photos. The reading the stub returns
 * is the server's view of a photographed bill: three lines matched to the order, one the reader could not tie to an
 * item, each with its page and box.
 */
type Call = { method: string; path: string; body: unknown };
const CENTRAL = { id: "gen-main", code: "GEN-MAIN", name: "Central store", kind: "central" as const };
const GOODS: WireGoodsIn = {
  places: [CENTRAL],
  suppliers: [{ id: "v1", code: "V-SANJ", name: "Sanjivani Hygiene Supplies" }],
  orders: [{
    id: "po1", poNo: "PO2612070042", vendorId: "v1", vendorName: "Sanjivani Hygiene Supplies", storeId: "gen-main", expectedDate: null,
    lines: [
      { itemId: "bag", itemCode: "HK-BAG", itemName: "Biomedical waste bag, yellow", baseUom: "piece", orderedBase: 500, unitCostPaise: 1300, dated: false, lastCostPaise: 1300 },
      { itemId: "san", itemCode: "HK-SAN", itemName: "Hand sanitiser 500 ml", baseUom: "bottle", orderedBase: 60, unitCostPaise: 16_000, dated: true, lastCostPaise: 16_000 },
      { itemId: "mop", itemCode: "HK-MOP", itemName: "Wet mop refill", baseUom: "piece", orderedBase: 40, unitCostPaise: 4500, dated: false, lastCostPaise: 4500 },
    ],
  }],
  grns: [], may: { capture: true, sign: false }, twoPerson: true,
};
const ref = (itemId: string, code: string, name: string, baseUom: string) => ({ itemId, code, name, baseUom, trackMode: "shelf" as const });
const LINE = (id: string, row: number, name: string | null, qty: number | null, ratePaise: number | null, match: WireDocLine["match"], over: Partial<WireDocLine> = {}): WireDocLine => ({
  id, sourceId: "s1", row, name, unit: "Nos", qty, ratePaise, gstRateBps: 1200, batchNo: null, expiry: null, code: null, category: null,
  box: { x: 0.04, y: 0.3 + row * 0.04, w: 0.92, h: 0.03 }, legible: "clear", sameAs: null, match, confidence: match.kind === "matched" ? "high" : match.kind === "unreadable" ? "low" : "check",
  ...over,
});
const READ: WireBillRead = {
  id: "r1", storeId: "gen-main", purchaseOrderId: "po1", madeBy: "keeper", madeAt: "2026-12-08T06:30:00.000Z",
  sources: [{ id: "s1", kind: "sheet", name: "sanjivani-bill.csv", lines: 4, status: "read", failure: null, mimeType: null, pageKind: null }],
  header: { vendorBillNo: "SH/2291", billDate: "2026-12-07", supplierName: "Sanjivani Hygiene Supplies", taxablePaise: null, gstPaise: null, totalPaise: null },
  lines: [
    LINE("b1", 1, "Biomedical waste bag, yellow", 500, 1300, { kind: "matched", how: "name", ...ref("bag", "HK-BAG", "Biomedical waste bag, yellow", "piece") }),
    LINE("b2", 2, "Hand sanitiser 500 ml", 60, 16_800, { kind: "matched", how: "name", ...ref("san", "HK-SAN", "Hand sanitiser 500 ml", "bottle") }, { batchNo: "B2231", expiry: "03/2028", gstRateBps: 1800 }),
    LINE("b3", 3, "Wet mop refil", 40, 4500, { kind: "likely", how: "near", ...ref("mop", "HK-MOP", "Wet mop refill", "piece") }, { legible: "unsure" }),
    LINE("b4", 4, null, 12, null, { kind: "unreadable" }, { legible: "unreadable" }),
  ],
  items: { bag: { dated: false, lastCostPaise: 1300 }, san: { dated: true, lastCostPaise: 16_000 }, mop: { dated: false, lastCostPaise: 4500 } },
  grnId: null, draft: null,
};

function mock(vision: "on" | "off"): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const method = init?.method ?? "GET";
    calls.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) as unknown : null });
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "keeper" }, permissions: { hospital: ["materials.grn.capture", "materials.stock.read"], scoped: { department: {}, floor: {} } } });
    if (path === "/stores/goods-in" && method === "GET") return json(GOODS);
    if (path === "/stores/goods-in" && method === "POST") return json({ grnId: "g1", grnNo: "GRN2612080001" });
    if (path === "/stores/bill-reads/setup") return json({ vision });
    if (path === "/stores/bill-reads" && method === "POST") return json({ ...READ, sources: [], lines: [], header: { ...READ.header, vendorBillNo: null, billDate: null, supplierName: null } });
    if (path === "/stores/bill-reads/r1/sheet" && method === "POST") return json(READ);
    if (path === "/stores/goods-in/items") return json({ items: [] });
    return new Response(JSON.stringify({ statusCode: 404, message: "no" }), { status: 404 });
  }));
  return calls;
}

beforeEach(() => { setToken("t"); window.innerWidth = 1366; window.localStorage.clear(); });
afterEach(async () => { vi.unstubAllGlobals(); await act(async () => { await i18next.changeLanguage("en"); }); });

const CSV = "Item,Unit,Qty,Rate\nBiomedical waste bag yellow,Nos,500,13\nHand sanitiser 500 ml,bottles,60,168\nWet mop refil,Nos,40,45\n,Nos,12,\n";

/** The keeper picks the supplier and the order, then fills from the supplier's bill (a sheet here). */
async function fillFromTheBill(calls: Call[]): Promise<void> {
  await screen.findByTestId("bill-strip");
  fireEvent.change(await screen.findByTestId("goods-supplier"), { target: { value: "v1" } });
  fireEvent.change(screen.getByTestId("goods-order"), { target: { value: "po1" } });
  fireEvent.change(screen.getByTestId("bill-file-input"), { target: { files: [new File([CSV], "sanjivani-bill.csv", { type: "text/csv" })] } });
  await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/stores/bill-reads/r1/sheet")).toBe(true));
  await screen.findByTestId("bill-loose-b4");
}
const counted = (itemId: string): string => (within(screen.getByTestId(`goods-line-${itemId}`)).getByTestId("goods-counted") as HTMLInputElement).value;

describe("Receive goods, filled from the bill (spec #1166)", () => {
  it("spec #1166 D2: the reader never fills Counted; Same as bill fills one line; All match the bill shows every line and quantity before it confirms them", async () => {
    const calls = mock("on");
    renderWithRouter(<StoresGoodsIn />);
    await fillFromTheBill(calls);
    // A reading for this delivery, against the order; the sheet is read in the browser and only its lines go up.
    expect(calls.find((c) => c.method === "POST" && c.path === "/stores/bill-reads")!.body).toMatchObject({ storeId: "gen-main", purchaseOrderId: "po1" });
    const sent = calls.find((c) => c.method === "POST" && c.path === "/stores/bill-reads/r1/sheet")!.body as { name: string; lines: { name: string; qty: number }[] };
    expect(sent.name).toBe("sanjivani-bill.csv");
    expect(sent.lines.map((l) => [l.name, l.qty])).toEqual([["Biomedical waste bag yellow", 500], ["Hand sanitiser 500 ml", 60], ["Wet mop refil", 40]]);

    // The bill filled item, billed quantity, rate, batch and expiry — and left every count empty.
    expect(["bag", "san", "mop"].map(counted)).toEqual(["", "", ""]);
    expect(within(screen.getByTestId("goods-line-san")).getByTestId("goods-ordered").textContent).toBe("60 · 60");
    expect((within(screen.getByTestId("goods-line-san")).getByTestId("goods-rate") as HTMLInputElement).value).toBe("168.00");
    expect((within(screen.getByTestId("goods-line-san")).getByTestId("goods-batch") as HTMLInputElement).value).toBe("B2231");
    expect((within(screen.getByTestId("goods-line-san")).getByTestId("goods-expiry") as HTMLInputElement).value).toBe("03-2028");
    expect((screen.getByTestId("goods-bill") as HTMLInputElement).value).toBe("SH/2291");
    // Green matched, gold "check the item" for the near spelling, red "could not read" for the line with no item.
    expect(screen.getByTestId("goods-line-bag").dataset.tone).toBe("ok");
    expect(screen.getByTestId("goods-line-mop").dataset.tone).toBe("check");
    expect(screen.getByTestId("bill-loose-b4").dataset.tone).toBe("bad");
    expect(screen.getAllByTestId("bill-crop").length).toBeGreaterThanOrEqual(4);
    expect(screen.getByTestId("bill-state").textContent).toBe(i18next.t("stores.goodsIn.bill.read", { count: 4, no: "SH/2291" }));

    // Same as bill: that line only.
    fireEvent.click(within(screen.getByTestId("goods-line-bag")).getByTestId("goods-same"));
    expect(["bag", "san", "mop"].map(counted)).toEqual(["500", "", ""]);

    // All match the bill: every line and quantity first; nothing set until the person says yes.
    fireEvent.change(within(screen.getByTestId("goods-line-bag")).getByTestId("goods-counted"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("bill-all"));
    const list = within(screen.getByTestId("bill-confirm")).getByTestId("bill-confirm-lines");
    expect([...list.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Biomedical waste bag, yellow: 500 piece", "Hand sanitiser 500 ml: 60 bottle", "Wet mop refill: 40 piece",
    ]);
    expect(["bag", "san", "mop"].map(counted)).toEqual(["", "", ""]);
    fireEvent.click(screen.getByTestId("bill-confirm-no"));
    expect(screen.queryByTestId("bill-confirm")).toBeNull();
    expect(["bag", "san", "mop"].map(counted)).toEqual(["", "", ""]);
    fireEvent.click(screen.getByTestId("bill-all"));
    fireEvent.click(screen.getByTestId("bill-confirm-yes"));
    expect(["bag", "san", "mop"].map(counted)).toEqual(["500", "60", "40"]);

    // Save waits for the line with no item; once removed, Save names the reading and each line's bill line.
    expect(screen.getByTestId("goods-receive")).toBeDisabled();
    fireEvent.click(within(screen.getByTestId("bill-loose-b4")).getByTestId("bill-loose-drop"));
    fireEvent.change(screen.getByTestId("goods-note"), { target: { value: "DC/1187" } });
    for (const id of ["bag", "san", "mop"]) fireEvent.click(within(screen.getByTestId(`goods-line-${id}`)).getByTestId("goods-check"));
    const reason = within(screen.getByTestId("goods-line-san")).getByTestId("goods-reason");
    fireEvent.change(reason, { target: { value: "mrp_revised" } });
    await waitFor(() => expect(screen.getByTestId("goods-receive")).toBeEnabled());
    fireEvent.click(screen.getByTestId("goods-receive"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/stores/goods-in")).toBe(true));
    expect(calls.find((c) => c.method === "POST" && c.path === "/stores/goods-in")!.body).toMatchObject({
      billReadId: "r1", invoiceNo: "SH/2291",
      lines: [
        { itemId: "bag", qtyInUom: 500, unitCostPaise: 1300, billLineId: "b1" },
        { itemId: "san", qtyInUom: 60, unitCostPaise: 16_800, batchNo: "B2231", expiryDate: "2028-03-31", billLineId: "b2" },
        { itemId: "mop", qtyInUom: 40, unitCostPaise: 4500, billLineId: "b3" },
      ],
    });
  });

  it("spec #1166 D6: with photo reading off, one line says so before any call, and typed entry still saves", async () => {
    const calls = mock("off");
    renderWithRouter(<StoresGoodsIn />);
    const state = await screen.findByTestId("bill-state");
    expect(state.textContent).toBe(i18next.t("stores.goodsIn.bill.off"));
    expect(screen.getAllByTestId("bill-state")).toHaveLength(1);
    expect(screen.getByTestId("bill-photo")).toBeDisabled();
    // A photo chosen anyway is sent nowhere: no reading is started, no page goes up.
    fireEvent.change(screen.getByTestId("bill-file-input"), { target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "bill.jpg", { type: "image/jpeg" })] } });
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.filter((c) => c.method === "POST" && c.path.startsWith("/stores/bill-reads"))).toEqual([]);

    // Typed entry, as before: the order fills, the keeper counts, Save goes without a reading.
    fireEvent.change(screen.getByTestId("goods-supplier"), { target: { value: "v1" } });
    fireEvent.change(screen.getByTestId("goods-order"), { target: { value: "po1" } });
    fireEvent.change(screen.getByTestId("goods-note"), { target: { value: "DC/1188" } });
    for (const [id, n] of [["bag", "500"], ["san", "60"], ["mop", "40"]] as const) {
      const row = screen.getByTestId(`goods-line-${id}`);
      fireEvent.change(within(row).getByTestId("goods-counted"), { target: { value: n } });
      fireEvent.click(within(row).getByTestId("goods-check"));
    }
    const san = screen.getByTestId("goods-line-san");
    fireEvent.change(within(san).getByTestId("goods-expiry"), { target: { value: "03-2028" } });
    fireEvent.change(within(san).getByTestId("goods-batch"), { target: { value: "B2231" } });
    await waitFor(() => expect(screen.getByTestId("goods-receive")).toBeEnabled());
    fireEvent.click(screen.getByTestId("goods-receive"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/stores/goods-in")).toBe(true));
    const body = calls.find((c) => c.method === "POST" && c.path === "/stores/goods-in")!.body as { billReadId: string | null; lines: unknown[] };
    expect(body.billReadId).toBeNull();
    expect(body.lines).toHaveLength(3);
  });

  async function stripAndLines(width: number, lang: "en" | "hi"): Promise<void> {
    window.innerWidth = width;
    await act(async () => { await i18next.changeLanguage(lang); });
    const calls = mock("on");
    const view = renderWithRouter(<StoresGoodsIn />);
    await fillFromTheBill(calls);
    const t = i18next.getFixedT(lang);
    const strip = screen.getByTestId("bill-strip");
    expect(within(strip).getByText(t("stores.goodsIn.bill.title"))).toBeInTheDocument();
    expect(within(screen.getByTestId("goods-line-bag")).getByTestId("goods-same").textContent).toBe(t("stores.goodsIn.bill.same"));
    expect(screen.getByTestId("bill-all").textContent).toBe(t("stores.goodsIn.bill.allMatch"));
    expect(within(screen.getByTestId("bill-loose-b4")).getByText(t("stores.goodsIn.bill.tone.bad"))).toBeInTheDocument();
    if (lang === "hi") {
      const en = i18next.getFixedT("en");
      for (const k of ["stores.goodsIn.bill.title", "stores.goodsIn.bill.sub", "stores.goodsIn.bill.photo", "stores.goodsIn.bill.file", "stores.goodsIn.bill.same",
        "stores.goodsIn.bill.allMatch", "stores.goodsIn.bill.confirmYes", "stores.goodsIn.bill.tone.check", "stores.goodsIn.bill.off"]) expect(t(k)).not.toBe(en(k));
    }
    // Every control the bill adds — the strip's two buttons, Same as bill, All match, the confirm's two, Remove — is 44 px.
    fireEvent.click(screen.getByTestId("bill-all"));
    const controls = [
      ...within(strip).getAllByRole("button"), ...screen.getAllByTestId("goods-same"), screen.getByTestId("bill-all"),
      ...within(screen.getByTestId("bill-confirm")).getAllByRole("button"), ...screen.getAllByTestId("bill-loose-drop"),
    ];
    expect(controls.length).toBeGreaterThanOrEqual(8);
    for (const el of controls) {
      const h = parseFloat(el.style.minHeight || "0");
      expect({ control: el.getAttribute("aria-label") ?? el.textContent, h: h >= 44 }).toEqual({ control: el.getAttribute("aria-label") ?? el.textContent, h: true });
    }
    // The strip wraps instead of pushing the page sideways at 390.
    expect(strip.style.flexWrap).toBe("wrap");
    expect(strip.style.maxWidth).toBe("100%");
    view.unmount();
  }

  it("spec #1166 D7: the strip and review lines are usable at 1366 and 390, Hindi and English, touch targets at least 44 px", async () => {
    await stripAndLines(1366, "en");
    await stripAndLines(390, "en");
    await stripAndLines(1366, "hi");
    await stripAndLines(390, "hi");
  });
});
