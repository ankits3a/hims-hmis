import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithProviders } from "../test-utils";
import { PharmacyRetail } from "./pharmacy-retail";
import type { WireRetailPreview, WireRetailSale, WireRetailShelfEntry, WireRetailState } from "../lib/pharmacy-api";

/** Spec #1073 D5 — the walk-in counter's UPI QR: shown for the cart, confirmed with the reference, voided by a new mode. */
type Reply = { status: number; body: unknown };
function mockRoutes(handlers: Record<string, Reply>): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const reply = handlers[`${init?.method ?? "GET"} ${raw.split("?")[0]!}`];
    if (reply === undefined) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }));
}
function bodies(method: string, path: string): Record<string, unknown>[] {
  return vi.mocked(fetch).mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === method && String(input).split("?")[0]!.endsWith(path))
    .map(([, init]) => JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>);
}

const STATE: WireRetailState = {
  storeCode: "PHARM-RETAIL", storePresent: true, state: "current", daysLeft: 400,
  licence: { id: "l1", form20No: "RLF20-1", form21No: "RLF21-1", validFrom: "2026-01-01", validTo: "2030-12-31", pharmacistInCharge: "A. K.", note: null, recordedBy: "u", recordedAt: "2026-01-01T00:00:00.000Z" },
};
const CROCIN: WireRetailShelfEntry = {
  medicineId: "m-croc", brandName: "Crocin 500", strengthLabel: "500 mg", form: "tablet", scheduleFlag: "OTC",
  itemId: "i-croc", itemCode: "CROC500", itemName: "Crocin 500 tablet", baseUom: "tablet", available: 10, scannedBatchId: null,
};
const PREVIEW: WireRetailPreview = {
  licence: STATE, prescriptionRequired: false, checks: null, discount: null, upiQr: true,
  lines: [{ lineIdx: 0, medicineId: "m-croc", brandName: "Crocin 500", strengthLabel: "500 mg", form: "tablet", scheduleFlag: "OTC", itemId: "i-croc", batchId: "b1", batchNo: "R-7", expiryDate: "2028-03-31", qtyBase: 10, fefoOverride: false,
    price: { unitPaise: 1234, grossPaise: 12345, discountPaise: 0, taxPaise: 1323, gstRateBps: 1200, amountPaise: 12345 } }],
  totals: { grossPaise: 12345, discountPaise: 0, taxPaise: 1323, roundingPaise: -45, netPayablePaise: 12300 },
  byTender: { cash: { netPayablePaise: 12300, roundingPaise: -45 }, digital: { netPayablePaise: 12345, roundingPaise: 0 } },
};
const SALE: WireRetailSale = {
  id: "cart", soldAt: new Date().toISOString(), soldBy: "u-ph", soldByName: "Rohit Mehta",
  patient: { id: "p1", uhid: "U0000123", name: "Ramesh Patil", phone: "9822001122", registeredHere: true },
  invoiceId: "inv-1", invoiceNo: "INV-26-000123", netPaise: 12345, scheduled: false, prescription: null, pharmacistRegNo: null,
  lines: [{ lineIdx: 0, medicineId: "m-croc", drugName: "Crocin 500", itemId: "i-croc", itemCode: "CROC500", itemName: "Crocin", batchId: "b1", batchNo: "R-7", expiryDate: "2028-03-31", qtyBase: 10, baseUom: "tablet", unitPaise: 1234, scheduleFlag: "OTC", fefoOverride: false }],
};
const QR = {
  qr: {
    id: "q9", kind: "walk_in", dispenseId: null, label: "W-12", status: "pending", amountPaise: 12345, cashPaise: 0, vpa: "demo.hospital@okaxis", payeeName: "Demo Hospital",
    uri: "upi://pay?pa=demo.hospital%40okaxis", qr: Array.from({ length: 21 }, (_, y) => Array.from({ length: 21 }, (_, x) => ((x + y) % 2 === 0 ? "1" : "0")).join("")),
    raisedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), closeReason: null,
  },
  reason: null,
};
const routes = (): Record<string, Reply> => ({
  "GET /api/pharmacy/retail/state": { status: 200, body: STATE },
  "GET /api/pharmacy/retail/sales": { status: 200, body: { items: [] } },
  "GET /api/pharmacy/retail/shelf": { status: 200, body: { items: [CROCIN] } },
  "GET /api/billing/sessions/current": { status: 200, body: { session: { id: "cs", cashierUserId: "u-ph", status: "open", openedAt: new Date().toISOString(), openingFloatPaise: 0, countedCashPaise: null, expectedCashPaise: null, variancePaise: null, closedAt: null } } },
  "POST /api/pharmacy/retail/preview": { status: 201, body: PREVIEW },
  "POST /api/pharmacy/retail/upi-qr": { status: 201, body: QR },
  "POST /api/pharmacy/retail/upi-qr/q9/received": { status: 201, body: SALE },
  "POST /api/pharmacy/upi-qrs/q9/void": { status: 201, body: { ...QR.qr, status: "voided" } },
});

async function pricedCart(): Promise<void> {
  renderWithProviders(<PharmacyRetail />);
  await userEvent.click(await screen.findByRole("button", { name: "New customer" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Ramesh Patil");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sex" }), "male");
  await userEvent.click(screen.getByRole("button", { name: "Use" }));
  await userEvent.type(screen.getByRole("combobox", { name: "Medicine name, item code, or scan the pack" }), "Croc");
  await userEvent.click(within(await screen.findByRole("listbox", { name: "On the walk-in shelf" })).getByRole("option", { name: /Crocin 500/ }));
  await userEvent.type(screen.getByRole("textbox", { name: "Quantity of Crocin 500" }), "10");
  await userEvent.click(screen.getByRole("button", { name: "Price the cart" }));
  await screen.findByTestId("retail-total");
}

describe("the walk-in counter's UPI QR (spec #1073)", () => {
  beforeEach(() => { setToken("t"); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("shows the server's QR for the cart and sells it on \"Received\" with the reference", async () => {
    mockRoutes(routes());
    await pricedCart();
    await userEvent.click(screen.getByRole("radio", { name: "UPI" }));
    await userEvent.click(await screen.findByRole("button", { name: "UPI QR" }));
    expect(await screen.findByTestId("retail-upi-qr-amount")).toHaveTextContent("₹123.45");
    expect(bodies("POST", "/retail/upi-qr")[0]).toMatchObject({ lines: [{ medicineId: "m-croc", itemId: "i-croc", qtyBase: 10 }] });
    expect(screen.getByRole("button", { name: "Received ₹123.45" })).toBeDisabled();
    await userEvent.type(screen.getByRole("textbox", { name: "Reference" }), "425512345678");
    await userEvent.click(screen.getByRole("button", { name: "Received ₹123.45" }));
    await screen.findByTestId("retail-sold");
    const [sent] = bodies("POST", "/retail/upi-qr/q9/received");
    expect(sent).toMatchObject({ refText: "425512345678", lines: [{ medicineId: "m-croc", qtyBase: 10 }], customer: { register: { name: "Ramesh Patil" } } });
    expect(sent!["draftId"]).toBe(bodies("POST", "/retail/upi-qr")[0]!["draftId"]);
    expect(sent!["tenders"]).toBeUndefined();
    expect(bodies("POST", "/retail/sales")).toEqual([]);
  });

  it("a new mode voids the waiting QR", async () => {
    mockRoutes(routes());
    await pricedCart();
    await userEvent.click(screen.getByRole("radio", { name: "UPI" }));
    await userEvent.click(await screen.findByRole("button", { name: "UPI QR" }));
    await screen.findByTestId("retail-upi-qr");
    await userEvent.click(screen.getByRole("radio", { name: "Cash" }));
    await waitFor(() => expect(bodies("POST", "/upi-qrs/q9/void")).toEqual([{ reason: "mode_changed" }]));
    expect(screen.queryByTestId("retail-upi-qr")).toBeNull();
  });
});
