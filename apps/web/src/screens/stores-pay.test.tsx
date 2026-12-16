import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithRouter } from "../test-utils";
import { StoresPayDesk } from "./stores-pay";
import type { WirePayBill, WirePayBookDraft, WirePayingDesk } from "@hmis/contracts";

/**
 * #1154 (R10) — the paying desk as the board's Paying artboard draws it: one book for pharmacy and Stores; search first;
 * chips with live counts; "Show"; one row per bill; a drawer per bill with its facts, its hold in one sentence and its
 * step's act; Book bill with Stores and pharmacy lines under their own headings; runs and payments as records; the desk by
 * step (spec #1116's six tabs, locked D9) reachable under More. Every act is S6a's intent with the body it always sent.
 */
type Call = { method: string; path: string; body: unknown };
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

const DESK: WirePayingDesk = {
  can: { book: true, release: true, prepare: true, record: true, owner: false, export: true },
  toBook: [
    { kind: "grn", id: "g1", no: "GRN2612050039", vendorId: "v4", vendorName: "Paper House", at: "2026-12-05T05:00:00.000Z", poNo: "MPO2612010039", source: "stores", invoiceNo: "PH/221" },
  ],
  holds: [],
  due: [
    { billId: "b1", billNo: "MSB2612060001", vendorBillNo: "SH/2291", vendorName: "Sanjivani Hygiene Supplies", msme: true, dueDate: "2027-01-21", daysLeft: 42, outstandingPaise: 1_560_000, status: "on_hold", dueWord: null, source: "stores", poNo: "MPO2611300042" },
    { billId: "b2", billNo: "MSB2612060002", vendorBillNo: "BE/0871", vendorName: "Bright Electricals", msme: true, dueDate: "2026-12-13", daysLeft: 3, outstandingPaise: 900_000, status: "accepted", dueWord: "due_soon", source: "stores", poNo: "MPO2612010047" },
    { billId: "b3", billNo: "MSB2612060003", vendorBillNo: "ML/55120", vendorName: "Medilink Pharma", msme: false, dueDate: "2027-01-15", daysLeft: 36, outstandingPaise: 14_238_000, status: "accepted", dueWord: null, source: "pharmacy", poNo: null },
  ],
  runs: [
    { id: "r1", runNo: "MPR2612080001", status: "draft", totalPaise: 500_000, bills: 1, msme: 0, heldOut: 1 },
    { id: "r2", runNo: "MPR2612010001", status: "authorised", totalPaise: 2_000_000, bills: 2, msme: 1, heldOut: 0 },
  ],
  payments: [{ id: "p1", paymentNo: "MSP2612090001", runNo: "MPR2612010001", vendorName: "Laundry Co", mode: "neft", reference: "SBIN526120912345", paidOn: today, amountPaise: 1_200_000 }],
  settings: { version: 0, holdsCoverPharmacy: false, msmeRule: "as_today", outOfPatternMultipleBps: 20_000, firstBillLimitPaise: 10_000_000, setAt: null, setBy: null },
};

const HOLD = {
  id: "h1", billId: "b1", billNo: "MSB2612060001", vendorName: "Sanjivani Hygiene Supplies", totalPaise: 1_560_000, msme: true, dueDate: "2027-01-21",
  kind: "pay_after_grn" as const, evidence: [], placedAt: "2026-12-06T05:00:00.000Z", endsAt: null, status: "open" as const, kept: null, released: null, canRelease: true, refusal: null,
};
const BILL_B1: WirePayBill = {
  billId: "b1", billNo: "MSB2612060001", vendorBillNo: "SH/2291", billDate: "2026-12-06", vendorName: "Sanjivani Hygiene Supplies", poNo: "MPO2611300042", source: "stores",
  status: "on_hold", totalPaise: 1_560_000, outstandingPaise: 1_560_000, msme: true, dueDate: "2027-01-21", daysLeft: 42,
  match: { ok: false, differences: [{ item: "Phenyl 1 L bottle", uom: "bottle", kind: "qty_over", billed: 60, expected: 50 }], acceptedReason: null },
  gst: { paise: 237_966, ratesBps: [1800], reverseChargeLines: 0 }, tds: { paise: null, checked: false }, bank: { state: "checked", until: null },
  holds: [HOLD], run: null,
};
const BILL_B2: WirePayBill = {
  ...BILL_B1, billId: "b2", billNo: "MSB2612060002", vendorBillNo: "BE/0871", vendorName: "Bright Electricals", status: "accepted", totalPaise: 900_000, outstandingPaise: 900_000,
  dueDate: "2026-12-13", daysLeft: 3, match: { ok: true, differences: [], acceptedReason: null }, holds: [],
};
const DRAFT: WirePayBookDraft = {
  kind: "grn", id: "g1", no: "GRN2612050039", vendorId: "v4", vendorName: "Paper House", poNo: "MPO2612010039", vendorBillNo: "PH/221", billDate: "2026-12-05",
  lines: [
    { itemId: "i1", itemName: "A4 paper ream", uom: "ream", qtyPacks: 40, ratePaise: 28_000, gstRateBps: 1200, storesLine: true, gstCredit: "eligible", reverseCharge: false },
    { itemId: "i2", itemName: "Gauze", uom: "piece", qtyPacks: 10, ratePaise: 500, gstRateBps: 500, storesLine: false, gstCredit: null, reverseCharge: false },
  ],
  expectedTotalPaise: 1_259_650, einvoiceApplicable: false, tdsChecked: false,
};

function mock(over: Record<string, unknown> = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const path = raw.replace(/^.*\/api/, "").split("?")[0]!;
    const method = init?.method ?? "GET";
    calls.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    const json = (b: unknown): Response => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    const key = `${method} ${path}`;
    if (key in over) return json(over[key]);
    if (path === "/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital: ["materials.bills.manage", "materials.payments.prepare", "materials.payments.record", "stores.holds.release"], scoped: { department: {}, floor: {} } } });
    if (path === "/stores/pay/desk") return json(DESK);
    if (path === "/stores/pay/bills/b1") return json(BILL_B1);
    if (path === "/stores/pay/bills/b2") return json(BILL_B2);
    if (key === "POST /stores/pay/holds/h1/release") return json({ ...HOLD, status: "released" });
    if (key === "GET /materials/payment-runs/r1") return json({ run: { id: "r1", runNo: "MPR2612080001", vendors: [{ vendorId: "v9", vendorName: "Laundry Co", msme: false, payPaise: 500_000, payment: null, lines: [{ billId: "b9", payPaise: 500_000, creditPaise: 0 }] }] } });
    if (key === "PATCH /materials/payment-runs/r1") return json({ run: { id: "r1", runNo: "MPR2612080001" } });
    if (key === "POST /materials/payment-runs") return json({ run: { id: "r3", runNo: "MPR2612100001" } });
    if (key === "GET /materials/payment-runs/r2") return json({ run: { id: "r2", runNo: "MPR2612010001", vendors: [{ vendorId: "v2", vendorName: "Bright Electricals", msme: true, payPaise: 900_000, payment: null, lines: [] }] } });
    if (key === "POST /stores/pay/runs/r2/pay") return json({});
    if (path === "/stores/pay/book/grn/g1") return json(DRAFT);
    if (key === "POST /stores/pay/book") return json({ billId: "b7", billNo: "MSB2612100007", status: "accepted", totalPaise: 1_259_650, holds: [] });
    if (path === "/copilot/notice") return json({ seen: true });
    return new Response("{}", { status: 404 });
  }));
  return calls;
}

const rowsShown = (): string[] => within(screen.getByTestId("pay-rows")).queryAllByTestId(/^pay-row-/).map((r) => r.getAttribute("data-testid")!.replace("pay-row-", ""));

beforeEach(() => { setToken("t"); window.innerWidth = 1366; window.innerHeight = 768; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("the paying desk, the board's Paying artboard (#1154 R10)", () => {
  it("draws the board: title and line, Exports for Tally, + Book a bill, the search, six chips with counts, Show, and one row per bill with its PO, Stores or pharmacy, amount, due and state", async () => {
    mock();
    renderWithRouter(<StoresPayDesk />, "/stores/pay");
    expect(await screen.findByRole("heading", { name: "Paying desk" })).toBeInTheDocument();
    expect(screen.getByText("Supplier bills for pharmacy and Stores, one book")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Exports for Tally" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "+ Book a bill" })).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Supplier, bill no. or PO")).toBeInTheDocument();
    await waitFor(() => expect(rowsShown()).toEqual(["bill:b1", "bill:b2", "bill:b3", "grn:g1"]));
    const chips = within(screen.getByRole("group", { name: "Bills by step" })).getAllByRole("button");
    expect(chips.map((c) => c.textContent)).toEqual(["To book1", "On hold1", "Due in 5 days1", "Ready to pay2", "Payment runs2", "Paid this month1"]);
    expect(screen.getByTestId("pay-chip-onHold").className).toContain("warn");
    expect(screen.getByTestId("pay-chip-ready").className).not.toContain("warn");

    const held = screen.getByTestId("pay-row-bill:b1");
    expect(within(held).getByText("Sanjivani Hygiene Supplies")).toBeInTheDocument();
    expect(within(held).getByText("SH/2291 · PO MPO2611300042 · Stores")).toBeInTheDocument();
    expect(within(held).getByText("15,600")).toBeInTheDocument();
    expect(within(held).getByText("21-01-2027 · MSME")).toBeInTheDocument();
    expect(within(held).getByText("On hold")).toBeInTheDocument();
    expect(within(screen.getByTestId("pay-row-bill:b2")).getByText("in 3 days · MSME")).toBeInTheDocument();
    expect(within(screen.getByTestId("pay-row-bill:b2")).getByText("Ready to pay")).toBeInTheDocument();
    expect(within(screen.getByTestId("pay-row-bill:b3")).getByText("ML/55120 · pharmacy")).toBeInTheDocument();
    const toBook = screen.getByTestId("pay-row-grn:g1");
    expect(within(toBook).getByText("PH/221 · PO MPO2612010039 · Stores")).toBeInTheDocument();
    expect(within(toBook).getByText("To book")).toBeInTheDocument();
  });

  it("search, chips and Show narrow the one list; a chip tapped again shows the whole book; runs and payments are records of their own", async () => {
    mock();
    const user = userEvent.setup();
    renderWithRouter(<StoresPayDesk />, "/stores/pay");
    await waitFor(() => expect(rowsShown()).toHaveLength(4));
    await user.selectOptions(screen.getByTestId("pay-show"), "stores");
    expect(rowsShown()).toEqual(["bill:b1", "bill:b2", "grn:g1"]);
    await user.selectOptions(screen.getByTestId("pay-show"), "pharmacy");
    expect(rowsShown()).toEqual(["bill:b3"]);
    await user.selectOptions(screen.getByTestId("pay-show"), "all");
    await user.type(screen.getByTestId("pay-search"), "BE/08");
    expect(rowsShown()).toEqual(["bill:b2"]);
    await user.clear(screen.getByTestId("pay-search"));
    await user.click(screen.getByTestId("pay-chip-dueSoon"));
    expect(rowsShown()).toEqual(["bill:b2"]);
    await user.click(screen.getByTestId("pay-chip-dueSoon"));
    expect(rowsShown()).toHaveLength(4);
    await user.click(screen.getByTestId("pay-chip-runs"));
    expect(rowsShown()).toEqual(["run:r1", "run:r2"]);
    expect(within(screen.getByTestId("pay-row-run:r2")).getByText("Authorised: pay now")).toBeInTheDocument();
    expect(screen.getByTestId("pay-make-run")).toBeInTheDocument();
    await user.click(screen.getByTestId("pay-chip-paid"));
    expect(rowsShown()).toEqual(["pay:p1"]);
    expect(within(screen.getByTestId("pay-row-pay:p1")).getByText("MSP2612090001 · NEFT · SBIN526120912345")).toBeInTheDocument();
  });

  it("a held bill's drawer: amount, the difference in words, GST, TDS, the MSME date, bank details, the hold in one sentence; Release hold takes a reason and sends S6a's release", async () => {
    const calls = mock();
    const user = userEvent.setup();
    renderWithRouter(<StoresPayDesk />, "/stores/pay");
    await user.click(await screen.findByTestId("pay-row-bill:b1"));
    const drawer = await screen.findByTestId("pay-bill-drawer");
    expect(within(drawer).getByRole("heading", { name: "Sanjivani Hygiene Supplies · SH/2291" })).toBeInTheDocument();
    expect(within(drawer).getByTestId("pay-bill-state")).toHaveTextContent("On hold · Goods not received");
    const facts = await within(drawer).findByTestId("pay-bill-facts");
    const pairs = [...facts.children].map((c) => c.textContent);
    expect(pairs).toEqual([
      "Bill amount", "₹ 15,600.00", "Matches PO and receipt", "No: received 50 of 60", "GST", "18% · ₹ 2,379.66 in the bill",
      "TDS", "Not checked: no signed TDS table yet", "Small supplier (MSME)", "Yes · pay by 21-01-2027", "Bank details", "Checked, unchanged",
    ]);
    expect(within(drawer).getByTestId("pay-why-pay_after_grn")).toHaveTextContent("Held because the bill is for 60 but 50 were received. Pay for 50, or wait for the supplier's credit note.");
    await user.click(within(drawer).getByTestId("pay-release"));
    const save = within(drawer).getByTestId("pay-hold-save");
    expect(save).toBeDisabled();
    await user.type(within(drawer).getByLabelText(/^Reason/), "Credit note for 10 received");
    await user.click(save);
    await waitFor(() => expect(calls.filter((c) => c.method === "POST").map((c) => [c.path, c.body])).toEqual([["/stores/pay/holds/h1/release", { reason: "Credit note for 10 received" }]]));
  });

  it("a ready bill joins the open draft run (its lines kept, this one added) — or a new draft when none is open — through materials' own run acts", async () => {
    let calls = mock();
    const user = userEvent.setup();
    const { unmount } = renderWithRouter(<StoresPayDesk />, "/stores/pay?bill=b2");
    const drawer = await screen.findByTestId("pay-bill-drawer");
    await user.click(await within(drawer).findByRole("button", { name: "Add to run MPR2612080001" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")).toBeDefined());
    expect(calls.find((c) => c.method === "PATCH")).toEqual({
      method: "PATCH", path: "/materials/payment-runs/r1", body: { lines: [{ billId: "b9", payPaise: 500_000 }, { billId: "b2", payPaise: 900_000 }] },
    });
    unmount();
    vi.unstubAllGlobals();

    calls = mock({ "GET /stores/pay/desk": { ...DESK, runs: [] } });
    renderWithRouter(<StoresPayDesk />, "/stores/pay?bill=b2");
    await user.click(await screen.findByRole("button", { name: "Add to a run" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")).toEqual({ method: "POST", path: "/materials/payment-runs", body: { lines: [{ billId: "b2", payPaise: 900_000 }] } }));
  });

  it("+ Book a bill: pick the delivery; Stores lines and pharmacy lines under their own headings, labels above the boxes; Book bill sends S6a's booking body", async () => {
    const calls = mock();
    const user = userEvent.setup();
    renderWithRouter(<StoresPayDesk />, "/stores/pay");
    await user.click(await screen.findByRole("button", { name: "+ Book a bill" }));
    await user.click(within(await screen.findByTestId("pay-new-drawer")).getByTestId("pay-pick-g1"));
    const drawer = await screen.findByTestId("pay-doc-drawer");
    const stores = await within(drawer).findByTestId("book-stores-lines");
    expect(within(stores).getByText("Stores lines")).toBeInTheDocument();
    expect(within(stores).getByText("A4 paper ream")).toBeInTheDocument();
    expect(within(stores).queryByText("Gauze")).toBeNull();
    const pharmacy = within(drawer).getByTestId("book-pharmacy-lines");
    expect(within(pharmacy).getByText("Pharmacy lines")).toBeInTheDocument();
    expect(within(pharmacy).getByText("Gauze")).toBeInTheDocument();
    expect(within(pharmacy).queryByLabelText("GST credit")).toBeNull();
    const paper = within(drawer).getByTestId("book-line-i1");
    await user.clear(within(paper).getByLabelText("Quantity (ream)"));
    await user.type(within(paper).getByLabelText("Quantity (ream)"), "38");
    expect(within(paper).getByLabelText("Rate ₹ per ream")).toHaveValue("280");
    await user.click(within(drawer).getByTestId("book-save"));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      kind: "grn", id: "g1", vendorBillNo: "PH/221", billDate: "2026-12-05",
      lines: [{ itemId: "i1", qtyPacks: 38, ratePaise: 28_000, gstCredit: "eligible", reverseCharge: false }, { itemId: "i2", qtyPacks: 10, ratePaise: 500 }],
    }));
    expect(await within(drawer).findByText("Booked: ready to pay")).toBeInTheDocument();
    expect(within(drawer).getByRole("button", { name: "Open the bill" })).toBeInTheDocument();
  });

  it("an authorised run's drawer records each supplier's payment with its UTR (materials' run read answers { run }, which the desk now reads)", async () => {
    const calls = mock();
    const user = userEvent.setup();
    renderWithRouter(<StoresPayDesk />, "/stores/pay?tab=runs");
    await user.click(await screen.findByTestId("pay-row-run:r2"));
    const drawer = await screen.findByTestId("pay-run-drawer");
    const vendor = await within(drawer).findByTestId("pay-vendor-v2");
    expect(within(vendor).getByText("Bright Electricals")).toBeInTheDocument();
    await user.selectOptions(within(vendor).getByLabelText("How paid"), "rtgs");
    await user.type(within(vendor).getByLabelText(/^UTR or reference/), "SBINR52026121012345678");
    await user.click(within(vendor).getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(calls.find((c) => c.path === "/stores/pay/runs/r2/pay")?.body).toEqual({ vendorId: "v2", mode: "rtgs", reference: "SBINR52026121012345678", paidOn: today }));
  });

  it("old links land on their chip (`?tab=due` from the MSME notice); More holds the views, and the desk by step keeps spec #1116's six names", async () => {
    mock();
    const user = userEvent.setup();
    renderWithRouter(<StoresPayDesk />, "/stores/pay?tab=due");
    await waitFor(() => expect(rowsShown()).toEqual(["bill:b2"]));
    expect(screen.getByTestId("pay-chip-dueSoon")).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByTestId("pay-more"));
    await user.click(screen.getByRole("menuitem", { name: "Paying desk by step" }));
    const tabs = await screen.findByRole("tablist");
    expect(within(tabs).getAllByRole("tab").map((t) => t.textContent)).toEqual(["To book", "Holds", "Due", "Runs", "Payments", "Exports"]);
    await user.click(screen.getByRole("button", { name: "← Paying desk" }));
    expect(await screen.findByTestId("pay-rows")).toBeInTheDocument();
  });
});
