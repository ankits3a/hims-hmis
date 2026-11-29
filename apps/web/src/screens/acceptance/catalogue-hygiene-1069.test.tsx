import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { ItemsView } from "../pharmacy-office/items";

/**
 * ACCEPTANCE — issue #1069, spec docs/specs/1069-pharmacy-catalogue-hygiene.md (owner APPROVED 2026-11-29): the web
 * half. D2's screen (the "New items" queue at the top of the items view shows a pending item's stock waiting) and D6's
 * (the data-quality chip reads its count, opens exactly its items, and drops by one when a slab is set in the row).
 * The server half: apps/core/src/modules/pharmacy/acceptance/catalogue-hygiene-1069.test.ts.
 */
type Call = { method: string; path: string; body: unknown };
const PERMS = ["pharmacy.items.approve", "pharmacy.sale_items.manage", "materials.stock.read"];

const ITEMS = [
  { itemId: "i-croc", code: "CROC500", name: "Crocin 500 tablet" },
  { itemId: "i-calp", code: "CALP500", name: "Calpol 500 tablet" },
  { itemId: "i-azee", code: "AZEE500", name: "Azee 500 tablet" },
].map((i) => ({
  ...i, baseUom: "tablet", medicineId: `m-${i.itemId}`, gstRateBps: null as number | null, hsnCode: "30049099", schedule: "OTC",
  storageClass: "ambient", ndpsClass: null, packs: [{ uom: "strip", multiplier: 10 }], counterPack: { uom: "strip", multiplier: 10 },
  mrpPaise: 3500, shelf: "A1", levels: { minBase: 10, reorderBase: 20, maxBase: 100 }, onHandBase: 50, onSale: true,
}));

const PENDING = {
  itemId: "i-dolo", code: "DOLO650", name: "Dolo 650 tablet", source: "new_drug_sheet",
  askedBy: { id: "u-ph", name: "ph.mehta" }, askedAt: "2026-11-28T05:00:00.000Z", ageMinutes: 26 * 60,
  medicine: { id: "m-dolo", name: "Dolo 650", form: "tablet", strength: "650 mg" }, schedule: "OTC",
  baseUom: "tablet", pack: { uom: "strip", multiplier: 15 }, mrpPaise: 3200, mrpUom: "strip", gstRateBps: 1200, hsnCode: "30049099",
  storageClass: "ambient", stockWaitingBase: 30, missing: [] as string[], twins: [],
};

function mock(): Call[] {
  const calls: Call[] = [];
  const slab = new Map(ITEMS.map((i) => [i.itemId, i.gstRateBps]));
  const quality = (): unknown => {
    const missing = ITEMS.filter((i) => slab.get(i.itemId) === null).map((i) => i.itemId);
    const keys = ["no_gst_slab", "no_hsn", "no_counter_pack", "no_schedule", "ndps_storage_mismatch", "no_mrp", "no_shelf_location", "no_min_max", "near_duplicates"];
    return {
      store: { id: "s-opd", code: "PHARM-OPD", name: "OPD pharmacy" }, stores: [{ id: "s-opd", code: "PHARM-OPD", name: "OPD pharmacy" }],
      checks: keys.map((key) => (key === "no_gst_slab" ? { key, count: missing.length, itemIds: missing } : { key, count: 0, itemIds: [] })),
      items: ITEMS.map((i) => ({ ...i, gstRateBps: slab.get(i.itemId) ?? null })), pairs: [],
    };
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.split("?")[0]!.replace(/^.*\/api/, "");
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown;
    calls.push({ method, path, body });
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u-boss" }, permissions: { hospital: PERMS, scoped: { department: {}, floor: {} } } });
    if (method === "GET" && path === "/pharmacy/office/new-items") return json({ rows: [PENDING] });
    if (method === "GET" && path === "/pharmacy/office/item-quality") return json(quality());
    const set = /^\/pharmacy\/sale-items\/([^/]+)\/gst-slab$/.exec(path);
    if (method === "PUT" && set !== null) {
      slab.set(set[1]!, (body as { rateBps: number }).rateBps);
      return json({ categoryChanged: true });
    }
    return new Response("{}", { status: 404 });
  }));
  return calls;
}

beforeEach(() => { setToken("t"); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("catalogue hygiene on the items view (spec #1069)", () => {
  it("spec #1069 D2: the New items queue shows a pending item's stock waiting", async () => {
    mock();
    renderWithRouter(<ItemsView />);
    const queue = await screen.findByTestId("new-items");
    const row = await within(queue).findByTestId("new-item-DOLO650");
    expect(row).toHaveTextContent("Dolo 650 tablet");
    expect(row).toHaveTextContent("ph.mehta");
    expect(row).toHaveTextContent(/Stock waiting/i);
    expect(row).toHaveTextContent(/30\s+tablet/);
  });

  it("spec #1069 D6: with 3 sale items lacking a GST slab the chip reads 3 and its list holds exactly those 3; setting one slab makes it 2", async () => {
    const calls = mock();
    const user = userEvent.setup();
    renderWithRouter(<ItemsView />);
    const chip = await screen.findByTestId("quality-chip-no_gst_slab");
    await waitFor(() => expect(chip).toHaveTextContent("3"));
    // A zero chip is grey.
    expect(screen.getByTestId("quality-chip-no_hsn")).toHaveAttribute("data-zero", "true");
    expect(chip).toHaveAttribute("data-zero", "false");

    await user.click(chip);
    const list = await screen.findByTestId("quality-list");
    await waitFor(() => expect(within(list).getAllByTestId(/^quality-row-/).map((r) => r.dataset.testid).sort())
      .toEqual(["quality-row-AZEE500", "quality-row-CALP500", "quality-row-CROC500"]));

    // The fix is in the row: Calpol's slab set to 12%.
    const calpol = within(list).getByTestId("quality-row-CALP500");
    await user.selectOptions(within(calpol).getByLabelText("GST slab · CALP500"), "1200");
    await user.click(within(calpol).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT" && c.path === "/pharmacy/sale-items/i-calp/gst-slab")).toBe(true));
    await waitFor(() => expect(screen.getByTestId("quality-chip-no_gst_slab")).toHaveTextContent("2"));
    await waitFor(() => expect(within(screen.getByTestId("quality-list")).getAllByTestId(/^quality-row-/)).toHaveLength(2));
  });
});
