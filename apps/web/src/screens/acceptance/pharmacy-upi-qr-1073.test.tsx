import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../../lib/api";
import { renderWithProviders } from "../../test-utils";
import { PharmacyDesk } from "../pharmacy-desk/pharmacy-desk";
import { resetDeskLog } from "../pharmacy-desk/log";
import { resetPaperNotice } from "../pharmacy-desk/paper";
import type { WireDispense, WireDispenseLine, WirePricedDraft } from "../../lib/pharmacy-api";

/**
 * ACCEPTANCE — issue #1073, spec docs/specs/1073-pharmacy-upi-qr.md (owner APPROVED 2026-11-29, ruling 0103): the
 * desk's bill column. The server prices the bill and draws the QR; the column asks for it, shows it, and confirms it.
 */
const navigate = vi.fn();
vi.mock("@tanstack/react-router", async (orig) => ({ ...(await orig<typeof import("@tanstack/react-router")>()), useNavigate: () => navigate }));
vi.mock("../../lib/print-api", async (orig) => ({
  ...(await orig<typeof import("../../lib/print-api")>()),
  printInFrame: () => true,
}));

type Reply = { status: number; body: unknown };
type Handler = Reply | ((init?: RequestInit) => Reply);
function mockRoutes(handlers: Record<string, Handler>): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const handler = handlers[`${init?.method ?? "GET"} ${raw.split("?")[0]!}`];
    if (handler === undefined) return new Response("{}", { status: 404 });
    const reply = typeof handler === "function" ? handler(init) : handler;
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }));
}
function bodies(method: string, path: string): unknown[] {
  return vi.mocked(fetch).mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === method && String(input).split("?")[0]!.endsWith(path))
    .map(([, init]) => JSON.parse(typeof init?.body === "string" ? init.body : "{}") as unknown);
}

const ME = "u-anita";
const UTR = "425512345678";
const LINE: WireDispenseLine = {
  lineIdx: 0, rxLine: { drug: "Crocin 500", medicineId: "m", dose: "1 tab", route: "oral", frequency: "1-0-1", durationDays: 5, instructions: null, noSubstitution: false },
  status: "open", declinedReason: null, substitutionType: "none", qtyBase: 10, scheduleFlag: "OTC",
  orderedMedicine: { id: "m", brandName: "Crocin 500", strengthLabel: null, form: "tablet" }, dispensedMedicine: { id: "m", brandName: "Crocin 500", strengthLabel: null, form: "tablet", scheduleFlag: "OTC" },
  item: { id: "it", code: "CROC500", name: "Crocin 500 tablet", baseUom: "tablet", uoms: [] }, saleable: true, available: 40, batchId: "b1",
  reservationId: "r1", ledgerEntryId: null, orderItemId: null, invoiceLineId: null, unitPaise: null, priceWinner: null, fefoOverride: false,
  pickNote: null, partlyChecked: false, batches: [], pickedBatch: { batchNo: "CR-1", expiryDate: "2027-12-31" },
};
function dispense(status: string): WireDispense {
  return {
    id: "d1", status, dispenseNo: "P2611290004", orderId: "o1", prescriptionId: "rx", prescriptionVersion: 1, encounterId: "e", storeResourceId: "s",
    scheduled: false, invoiceId: status === "picked" ? null : "inv1", identityConfirmedVia: null, claimedAt: null, verifiedAt: null,
    pickedAt: new Date().toISOString(), billedAt: null, handedOverAt: null, cancelReason: null, claimedBy: ME, claimedByName: "Anita Verma",
    patient: { id: "p", uhid: "U004", name: "Kamla Bai", alias: null, restricted: false }, allergies: [], lines: [LINE],
  };
}
/** A bill of `rawPaise`: UPI alone pays it to the paisa, cash to the nearest rupee (0019). */
function preview(rawPaise: number, over: Partial<WirePricedDraft> = {}): WirePricedDraft {
  const cash = Math.round(rawPaise / 100) * 100;
  return {
    lines: [{ lineId: "l", serviceId: "s", serviceName: "Crocin 500 tablet", qty: rawPaise === 12345 ? 10 : 20, unitPaise: 1234, grossPaise: rawPaise, discountPaise: 0, netPaise: rawPaise, gst: { rateBps: 1200, exempt: false } }],
    totals: { grossPaise: rawPaise, discountPaise: 0, cgstPaise: 0, sgstPaise: 0, rawTotalPaise: rawPaise, netPayablePaise: cash, roundingPaise: cash - rawPaise },
    byTender: { cash: { netPayablePaise: cash, roundingPaise: cash - rawPaise }, digital: { netPayablePaise: rawPaise, roundingPaise: 0 } },
    upiQr: true,
    ...over,
  };
}
/** The square the server drew, and the pending QR around it; it waits fifteen minutes from now. */
function qrAnswer(amountPaise: number, cashPaise = 0): { qr: Record<string, unknown>; reason: null } {
  const row = (y: number): string => Array.from({ length: 21 }, (_, x) => ((x * y + x) % 3 === 0 ? "1" : "0")).join("");
  return {
    qr: {
      id: "q1", kind: "dispense", dispenseId: "d1", label: "P2611290004", status: "pending", amountPaise, cashPaise,
      vpa: "demo.hospital@okaxis", payeeName: "Demo Hospital", uri: "upi://pay?pa=demo.hospital%40okaxis", qr: Array.from({ length: 21 }, (_, y) => row(y)),
      raisedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), closeReason: null,
    },
    reason: null,
  };
}
const desk = (bill: WirePricedDraft, extra: Record<string, Handler> = {}): Record<string, Handler> => ({
  "GET /api/auth/me": { status: 200, body: { actor: { type: "user", id: ME } } },
  "GET /api/pharmacy/queue": { status: 200, body: { items: [] } },
  "GET /api/pharmacy/summary": { status: 404, body: {} },
  "GET /api/billing/sessions/current": { status: 200, body: { session: { id: "cs", cashierUserId: ME, status: "open", openedAt: new Date().toISOString(), openingFloatPaise: 0, countedCashPaise: null, expectedCashPaise: null, variancePaise: null, closedAt: null } } },
  "GET /api/pharmacy/dispenses/d1/bill/preview": { status: 200, body: bill },
  "GET /api/pharmacy/dispenses/d1": { status: 200, body: dispense("picked") },
  "GET /api/pharmacy/dispenses/d1/print": { status: 200, body: { jobs: [] } },
  "POST /api/pharmacy/dispenses/d1/print": { status: 201, body: { via: "relay", jobs: [] } },
  ...extra,
});

describe("#1073 — the UPI QR on the desk's bill column", () => {
  beforeEach(() => { setToken("t"); navigate.mockReset(); resetDeskLog(); resetPaperNotice(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("spec #1073 D3: \"Received\" waits for the UPI reference, then confirms the QR with it", async () => {
    mockRoutes(desk(preview(12345), {
      "POST /api/pharmacy/dispenses/d1/upi-qr": { status: 201, body: qrAnswer(12345) },
      "POST /api/pharmacy/dispenses/d1/upi-qr/q1/received": { status: 201, body: dispense("billed") },
    }));
    renderWithProviders(<PharmacyDesk ticketId="d1" />);
    const rail = await screen.findByTestId("desk-bill");
    await within(rail).findByTestId("desk-payable");
    await userEvent.click(within(rail).getByRole("radio", { name: /^UPI/ }));
    await userEvent.click(within(rail).getByRole("button", { name: "UPI QR" }));
    await within(rail).findByTestId("desk-upi-qr");
    expect(bodies("POST", "/d1/upi-qr")).toEqual([{}]);
    expect(within(rail).getByTestId("desk-upi-qr-amount")).toHaveTextContent("₹123.45");

    const received = within(rail).getByRole("button", { name: /Received ₹123.45/ });
    expect(received).toBeDisabled();
    await userEvent.type(within(rail).getByRole("textbox", { name: "UPI reference (UTR)" }), UTR);
    expect(received).toBeEnabled();
    await userEvent.click(received);
    await waitFor(() => expect(bodies("POST", "/d1/upi-qr/q1/received")).toEqual([{ refText: UTR }]));
    expect(bodies("POST", "/d1/bill")).toEqual([]);
  });

  it("spec #1073 D6: a split of ₹200 cash shows the QR for the rest only", async () => {
    mockRoutes(desk(preview(24690), {
      "POST /api/pharmacy/dispenses/d1/upi-qr": { status: 201, body: qrAnswer(4700, 20000) },
      "POST /api/pharmacy/dispenses/d1/upi-qr/q1/received": { status: 201, body: dispense("billed") },
    }));
    renderWithProviders(<PharmacyDesk ticketId="d1" />);
    const rail = await screen.findByTestId("desk-bill");
    await within(rail).findByTestId("desk-payable");
    await userEvent.click(within(rail).getByRole("radio", { name: /^Split/ }));
    await userEvent.type(within(rail).getByRole("textbox", { name: "cash part" }), "200");
    await userEvent.click(within(rail).getByRole("button", { name: "UPI QR" }));
    await within(rail).findByTestId("desk-upi-qr");
    expect(bodies("POST", "/d1/upi-qr")).toEqual([{ cashPaise: 20000 }]);
    expect(within(rail).getByTestId("desk-upi-qr-amount")).toHaveTextContent("₹47.00");

    await userEvent.type(within(rail).getByRole("textbox", { name: "UPI reference (UTR)" }), UTR);
    await userEvent.click(within(rail).getByRole("button", { name: /Received ₹47.00/ }));
    await waitFor(() => expect(bodies("POST", "/d1/upi-qr/q1/received")).toEqual([{ refText: UTR, cashPaise: 20000 }]));
  });

  it("spec #1073 D8: no QR is offered when no UPI id is set, or when the medicines are free", async () => {
    /** The UPI QR key on this bill once UPI is chosen, or null. */
    async function qrKey(bill: WirePricedDraft): Promise<HTMLElement | null> {
      mockRoutes(desk(bill));
      const view = renderWithProviders(<PharmacyDesk ticketId="d1" />);
      const rail = await screen.findByTestId("desk-bill");
      if (bill.free === true) {
        await within(rail).findByTestId("desk-free");
      } else {
        await within(rail).findByTestId("desk-payable");
        await userEvent.click(within(rail).getByRole("radio", { name: /^UPI/ }));
      }
      const key = within(rail).queryByRole("button", { name: "UPI QR" });
      view.unmount();
      vi.unstubAllGlobals();
      return key;
    }
    // A UPI id is set: the key is there.
    expect(await qrKey(preview(12345))).not.toBeNull();
    // No UPI id set: none — the typed reference still pays it, as before.
    expect(await qrKey(preview(12345, { upiQr: false }))).toBeNull();
    // Free medicines (0083): none.
    expect(await qrKey(preview(12345, { free: true, upiQr: false }))).toBeNull();
  });
});
