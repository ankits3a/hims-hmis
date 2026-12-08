import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18next from "i18next";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { StoresBulk } from "../stores-bulk";
import { linesFromGrid, mapColumns } from "../stores-bulk-model";
import type { WireBulkBatch, WireBulkLine } from "@hmis/contracts";

/**
 * ACCEPTANCE — issue #1164, spec docs/specs/1164-stores-bulk-items.md (owner APPROVED 2026-12-08, decision 0106): the
 * web half. D1 (any sheet's columns placed by the agent, or exactly the unplaced ones asked), D6 (with photo reading
 * off the screen says so in one line and a sheet still loads) and D8 (the review table at 1366 and 390, English and
 * Hindi, every control at least 44 px). The server half: apps/core/src/modules/stores/acceptance/stores-bulk-1164.test.ts.
 */
type Call = { method: string; path: string; body: unknown };

const MATCHED: WireBulkLine = {
  id: "l1", sourceId: "s1", row: 1, name: "Gloves L box 100", unit: "box", qty: 36, ratePaise: 21_000, batchNo: null, expiry: null, code: null,
  category: null, box: { x: 0.05, y: 0.1, w: 0.9, h: 0.04 }, legible: "clear", sameAs: null,
  match: { kind: "matched", how: "alias", itemId: "i1", code: "PCC-GLOV-0001", name: "Examination gloves (box of 100)", baseUom: "box", trackMode: "shelf" },
};
const NEW: WireBulkLine = {
  id: "l2", sourceId: "s1", row: 2, name: "Phenyl 5 ltr can", unit: "can", qty: 12, ratePaise: 34_000, batchNo: null, expiry: null, code: null,
  category: null, box: { x: 0.05, y: 0.15, w: 0.9, h: 0.04 }, legible: "clear", sameAs: null,
  match: { kind: "new", suggest: { code: "HSK-PHEN-0001", name: "Phenyl 5 ltr can", class: "consumable", category: "HSK", trackMode: "shelf", unit: "can" } },
};
const SMUDGED: WireBulkLine = {
  id: "l3", sourceId: "s1", row: 3, name: null, unit: null, qty: null, ratePaise: null, batchNo: null, expiry: null, code: null,
  category: null, box: { x: 0.05, y: 0.2, w: 0.9, h: 0.04 }, legible: "unreadable", sameAs: null, match: { kind: "unreadable" },
};
const BATCH: WireBulkBatch = {
  id: "b1", status: "draft", storeId: null, storeName: null, madeBy: "u1", madeAt: "2026-12-08T05:30:00.000Z", confirmedBy: null, confirmedAt: null,
  signedBy: null, signedAt: null, declineReason: null,
  sources: [{ id: "s1", kind: "photo", name: "Register page 1", status: "read", failure: null, lines: 3, mimeType: "image/jpeg" }],
  lines: [MATCHED, NEW, SMUDGED], saved: null, may: { edit: true, sign: false },
};
const SETUP = (vision: "on" | "off") => ({
  vision,
  stores: [{ id: "g1", code: "GEN-MAIN", name: "Central store (non-drug)", kind: "central", parentId: null, departmentId: null, suppliedBy: null, custodianRoles: ["storekeeper"] }],
  categories: [{ id: "c1", code: "HSK", name: "Housekeeping and sanitation", nameHi: "सफ़ाई और हाउसकीपिंग", parentId: null, active: true }],
});

function mock(vision: "on" | "off"): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ method, path, body });
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital: ["stores.masters.manage"], scoped: { department: {}, floor: {} } } });
    if (path === "/stores/bulk/setup") return json(SETUP(vision));
    if (path === "/stores/bulk" && method === "GET") return json({ batches: [] });
    if (path === "/stores/bulk" && method === "POST") return json({ ...BATCH, id: "b2", sources: [], lines: [] });
    if (path === "/stores/bulk/b1" && method === "GET") return json(BATCH);
    if (/^\/stores\/bulk\/b1\/pages\/s1\/image$/.test(path)) return json({ mimeType: "image/jpeg", imageBase64: "" });
    if (path === "/stores/bulk/b2/sheet" && method === "POST") {
      const lines = (body!.lines as { name: string; unit: string | null; qty: number | null }[]).map((l, i): WireBulkLine => ({
        ...NEW, id: `n${String(i + 1)}`, sourceId: "s9", row: i + 1, name: l.name, unit: l.unit, qty: l.qty, ratePaise: null, box: null,
        match: { kind: "new", suggest: { code: `HSK-X-000${String(i + 1)}`, name: l.name, class: "consumable", category: "HSK", trackMode: "shelf", unit: l.unit ?? "piece" } },
      }));
      return json({ ...BATCH, id: "b2", sources: [{ id: "s9", kind: "sheet", name: String(body!.name), status: "read", failure: null, lines: lines.length, mimeType: null }], lines });
    }
    return new Response(JSON.stringify({ statusCode: 404, message: "no" }), { status: 404 });
  }));
  return calls;
}

beforeEach(() => { setToken("t"); window.innerWidth = 1366; });
afterEach(async () => { vi.unstubAllGlobals(); await act(async () => { await i18next.changeLanguage("en"); }); });

describe("the agent places a sheet's columns (spec #1164)", () => {
  it("spec #1164 D1: a sheet with unknown headers maps name/unit/quantity by itself, or asks for exactly the columns it cannot place", () => {
    // Headings nobody wrote for us: "Particulars", "UOM", "Bal.". The serial is skipped; "Loc" cannot be placed and is asked.
    const register = [
      ["S.No", "Particulars", "UOM", "Bal.", "Loc"],
      ["1", "Phenyl 5 L can", "can", "12", "R2"],
      ["2", "Yellow bag big", "pcs", "400", "R3"],
      ["3", "Tube light 20W", "nos", "25", "R3"],
    ];
    const m = mapColumns(register);
    expect(m.headerRow).toBe(0);
    expect(m.fields).toMatchObject({ name: 1, unit: 2, qty: 3 });
    expect(m.ask).toEqual([4]);
    expect(linesFromGrid(register, m)[0]).toMatchObject({ name: "Phenyl 5 L can", unit: "can", qty: 12 });
    expect(linesFromGrid(register, m)).toHaveLength(3);

    // No headings it knows at all: the values place the columns (long text, a unit word, whole numbers). Nothing to ask.
    const bare = [
      ["A", "B", "C"],
      ["Phenyl 5 L can", "can", "12"],
      ["Examination gloves box of 100", "box", "36"],
      ["Dustbin 20 L pedal", "pcs", "18"],
    ];
    const n = mapColumns(bare);
    expect(n.fields).toMatchObject({ name: 0, unit: 1, qty: 2 });
    expect(n.ask).toEqual([]);

    // Two columns of whole numbers and no item name: it cannot tell them apart, so it asks about exactly those two.
    const numbers = [["X", "Y"], ["12", "40"], ["7", "3"]];
    const o = mapColumns(numbers);
    expect(o.ask).toEqual([0, 1]);
    expect(o.fields.name).toBeUndefined();
  });
});

describe("Add items in bulk on the screen (spec #1164)", () => {
  it("spec #1164 D6: with photo reading off, the screen says so in one line and a sheet still loads", async () => {
    const calls = mock("off");
    renderWithRouter(<StoresBulk />, "/stores/bulk");

    const notice = await screen.findByTestId("bulk-vision-notice");
    expect(notice.textContent).toBe(i18next.t("stores.bulk.visionOff"));
    expect(notice.textContent ?? "").not.toMatch(/\n/);
    expect(screen.getAllByTestId("bulk-vision-notice")).toHaveLength(1);
    expect(screen.getByTestId("bulk-take-photos")).toBeDisabled();

    // A photo picked anyway is not sent anywhere.
    const input = screen.getByTestId("bulk-file-input") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "page1.jpg", { type: "image/jpeg" })] } });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.some((c) => c.method === "POST" && /\/pages$/.test(c.path))).toBe(false);

    // A sheet still works: read in the browser, its columns placed, its lines sent for matching and shown for review.
    const csv = "Item,Unit,Qty\nPhenyl 5 L can,can,12\nYellow bag big,pcs,400\n";
    fireEvent.change(input, { target: { files: [new File([csv], "old-stock.csv", { type: "text/csv" })] } });
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/stores/bulk/b2/sheet")).toBe(true));
    const sent = calls.find((c) => c.path === "/stores/bulk/b2/sheet")!.body as { name: string; lines: { name: string; unit: string; qty: number }[] };
    expect(sent.name).toBe("old-stock.csv");
    expect(sent.lines).toEqual([
      expect.objectContaining({ name: "Phenyl 5 L can", unit: "can", qty: 12 }),
      expect.objectContaining({ name: "Yellow bag big", unit: "pcs", qty: 400 }),
    ]);
    expect(await screen.findAllByTestId(/^bulk-row-/)).toHaveLength(2);
  });

  async function reviewTable(width: number, lang: "en" | "hi"): Promise<void> {
    window.innerWidth = width;
    await act(async () => { await i18next.changeLanguage(lang); });
    mock("on");
    const view = renderWithRouter(<StoresBulk />, "/stores/bulk?batch=b1");

    const rows = await screen.findAllByTestId(/^bulk-row-/);
    expect(rows).toHaveLength(3);
    const t = i18next.getFixedT(lang);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(t("stores.bulk.title"));
    expect(within(screen.getByTestId("bulk-row-l1")).getByText(t("stores.bulk.result.matched"))).toBeInTheDocument();
    expect(within(screen.getByTestId("bulk-row-l2")).getByText(t("stores.bulk.result.new"))).toBeInTheDocument();
    expect(within(screen.getByTestId("bulk-row-l3")).getByText(t("stores.bulk.result.unreadable"))).toBeInTheDocument();
    if (lang === "hi") {
      const en = i18next.getFixedT("en");
      for (const k of ["stores.bulk.title", "stores.bulk.result.matched", "stores.bulk.result.new", "stores.bulk.result.unreadable"]) expect(t(k)).not.toBe(en(k));
    }
    // The line that could not be read starts unticked: Save counts the two others.
    expect(screen.getByTestId("bulk-save").textContent).toMatch(/2/);

    // Every control of the screen's own (chips, ticks, rows, the store, Save) is a 44 px target.
    const main = screen.getByTestId("bulk-main");
    const controls = [
      ...within(main).getAllByRole("button"), ...within(main).getAllByRole("checkbox"), ...within(main).queryAllByRole("combobox"),
    ];
    expect(controls.length).toBeGreaterThan(8);
    for (const el of controls) {
      const h = Math.max(parseFloat(el.style.minHeight || "0"), parseFloat(el.style.height || "0"));
      expect({ control: el.getAttribute("aria-label") ?? el.textContent, h: h >= 44 }).toEqual({ control: el.getAttribute("aria-label") ?? el.textContent, h: true });
    }
    // No sideways scroll at any width: the screen clips and never sets a width wider than the window.
    const root = screen.getByTestId("stores-bulk");
    expect(root.style.overflowX).toBe("hidden");
    expect(root.style.maxWidth).toBe("100%");
    view.unmount();
  }

  it("spec #1164 D8: the review table is usable at 1366 and 390, in English and Hindi, with 44 px targets", async () => {
    await reviewTable(1366, "en");
    await reviewTable(390, "en");
    await reviewTable(1366, "hi");
    await reviewTable(390, "hi");
  });
});
