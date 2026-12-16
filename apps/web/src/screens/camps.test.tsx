import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithProviders } from "../test-utils";
import { CampDay } from "./camp-day";
import { CampPassLine } from "../components/camp-pass-line";

/**
 * MEDICAL CAMPS #1156 — the camp day on the web: registration sends the phone, the person and the
 * consent the patient gave (D2, D3); a patient with a pass shows the code and slot (D6) and prints the
 * card through the browser; the desk line says why a pass will not free a visit (D8).
 */
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useParams: () => ({ campId: "C1" }),
}));
const printed: unknown[] = [];
vi.mock("../lib/browser-print", () => ({
  printDocumentHere: async (doc: unknown) => { printed.push(doc); return "printed"; },
}));

type Reply = { status: number; body: unknown };
const calls: { key: string; body: unknown }[] = [];

function mockRoutes(handlers: Record<string, Reply>): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const key = `${init?.method ?? "GET"} ${raw.split("?")[0]!}`;
    calls.push({ key, body: init?.body === undefined ? null : JSON.parse(String(init.body)) });
    const reply = handlers[key];
    if (reply === undefined) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }));
}

const PERMS = ["camps.read", "camps.register", "camps.consult", "camps.pass.issue", "camps.calls.work", "opd.visits.open"];
const ME: Reply = { status: 200, body: { actor: { type: "user", id: "u1" }, permissions: { hospital: PERMS, scoped: { department: {}, floor: {} } } } };
const DETAIL: Reply = {
  status: 200,
  body: {
    camp: { id: "C1", title: "Village health camp", campDate: "2026-12-26", place: "School", theme: "general", passValidityDays: 15, testDiscountPercent: 0, createdAt: "2026-12-20T00:00:00Z" },
    team: [], doctors: [{ doctorId: "D1", displayName: "Dr Camp", departmentId: "DEP" }],
  },
};
const ROW = {
  registrationId: "R1", patientId: "P1", uhid: "CRK-0001", name: "Ramesh Kumar", sex: "male", dob: null, phone: "9876511111",
  village: "Village A", registeredAt: "2026-12-26T05:00:00Z", consentWhatsapp: true, consentSms: true,
  screening: {
    bpSystolic: 190, bpDiastolic: 112, sugarMgdl: 320, hbGdl: 10.5, spo2: 97, heightCm: 165, weightKg: 70, bmi: 25.7,
    visionLeft: null, visionRight: null, flags: ["bp_high", "sugar_high", "hb_low"], highRisk: true, recordedAt: "2026-12-26T05:10:00Z",
  },
  consult: { doctorId: "D1", doctorName: "Dr Camp", findings: "Raised BP", advice: "HbA1c", medicines: [] },
  pass: { id: "V1", code: "ABCD-EFGH", validTo: "2027-01-10T18:29:59.999Z", doctorId: "D1", slotStart: "2026-12-28T04:00:00.000Z" },
  dispensed: [], messagesStopped: false,
};

beforeEach(() => { setToken("t"); calls.length = 0; printed.length = 0; });
afterEach(() => { vi.unstubAllGlobals(); });

it("registers a patient with the phone, the person and the consent the patient gave", async () => {
  mockRoutes({
    "GET /api/auth/me": ME, "GET /api/camps/C1": DETAIL, "GET /api/camps/C1/roster": { status: 200, body: [] },
    "GET /api/camps/household": { status: 200, body: [] },
    "POST /api/camps/C1/registrations": { status: 201, body: { registration: { id: "R9" }, patientId: "P9", uhid: "CRK-0009", returning: false } },
  });
  const user = userEvent.setup();
  renderWithProviders(<CampDay />);
  await user.type(await screen.findByTestId("camp-reg-phone"), "98765 22222");
  await user.click(screen.getByTestId("camp-consent-wa"));
  await user.type(screen.getByTestId("camp-reg-name"), "Sunita Devi");
  await user.type(screen.getByTestId("camp-reg-age"), "47");
  await user.click(screen.getByRole("radio", { name: "Female" }));
  await user.click(screen.getByTestId("camp-reg-save"));
  await waitFor(() => expect(calls.some((c) => c.key === "POST /api/camps/C1/registrations")).toBe(true));
  const post = calls.find((c) => c.key === "POST /api/camps/C1/registrations")!;
  expect(post.body).toMatchObject({
    name: "Sunita Devi", phone: "9876522222", ageYears: 47, sex: "female", consent: { whatsapp: true, sms: false },
  });
});

it("shows a patient's flags, pass code and slot, and prints the card on the 3-inch printer", async () => {
  mockRoutes({
    "GET /api/auth/me": ME, "GET /api/camps/C1": DETAIL, "GET /api/camps/C1/roster": { status: 200, body: [ROW] },
    "GET /api/camps/registrations/R1/card": { status: 200, body: { title: "Camp card", page: { widthMm: 72, heightMm: null }, html: "<p>card</p>" } },
  });
  const user = userEvent.setup();
  renderWithProviders(<CampDay />);
  await user.click(await screen.findByRole("radio", { name: "Patients" }));
  await user.click(await screen.findByTestId("camp-patient-row"));
  expect(await screen.findByTestId("camp-flags")).toHaveTextContent("BP very high");
  expect(screen.getByTestId("camp-pass")).toHaveTextContent("ABCD-EFGH");
  expect(screen.getByTestId("camp-pass")).toHaveTextContent("28 Dec 2026, 09:30");
  await user.click(screen.getByTestId("camp-print-thermal"));
  await waitFor(() => expect(printed).toHaveLength(1));
  expect(calls.some((c) => c.key === "GET /api/camps/registrations/R1/card")).toBe(true);
});

it("tells the front desk why a camp pass will not free this visit", async () => {
  mockRoutes({
    "GET /api/auth/me": ME,
    "GET /api/camps/passes": { status: 200, body: [{ state: "expired", code: "ABCD-EFGH", validTo: "2026-08-31", usedOn: null, reason: "" }] },
  });
  renderWithProviders(<CampPassLine patientId="P1" />);
  expect(await screen.findByTestId("camp-pass-line")).toHaveTextContent("Camp pass ABCD-EFGH expired on 31 Aug 2026");
});

// ── PART 2 (#1156): the call outcome, medicines given, the report ──

it("logs a call outcome from the call list (D9)", async () => {
  mockRoutes({
    "GET /api/auth/me": ME, "GET /api/camps/C1": DETAIL, "GET /api/camps/C1/roster": { status: 200, body: [ROW] },
    "GET /api/camps/calls": { status: 200, body: [{
      registrationId: "R1", campId: "C1", campTitle: "Village health camp", patientId: "P1", uhid: "CRK-0001", name: "Ramesh Kumar",
      phone: "9876511111", reason: "no_show", reasons: ["no_show"], flags: [], dueBy: "2026-12-29T03:30:00.000Z",
      attempts: 0, lastOutcome: null, lastNote: null, slotStart: "2026-12-28T04:00:00.000Z", passCode: "ABCD-EFGH", passValidTo: "2027-01-10T18:29:59.999Z",
    }] },
    "POST /api/camps/registrations/R1/calls": { status: 201, body: { id: "K1" } },
  });
  const user = userEvent.setup();
  renderWithProviders(<CampDay />);
  await user.click(await screen.findByRole("radio", { name: "Calls" }));
  expect(await screen.findByTestId("camp-call-row")).toHaveTextContent("Missed the slot");
  await user.click(screen.getByRole("button", { name: "After the call" }));
  await user.click(screen.getByRole("radio", { name: "No answer" }));
  await user.click(screen.getByTestId("camp-call-save"));
  await waitFor(() => expect(calls.some((c) => c.key === "POST /api/camps/registrations/R1/calls")).toBe(true));
  expect(calls.find((c) => c.key === "POST /api/camps/registrations/R1/calls")!.body).toEqual({ outcome: "no_answer" });
});

it("gives medicines from the camp's stock, and shows what was given with its batch (D5)", async () => {
  mockRoutes({
    "GET /api/auth/me": { status: 200, body: { actor: { type: "user", id: "u1" }, permissions: { hospital: [...PERMS, "camps.dispense"], scoped: { department: {}, floor: {} } } } },
    "GET /api/camps/C1": DETAIL,
    "GET /api/camps/C1/roster": { status: 200, body: [{ ...ROW, dispensed: [{ itemName: "Paracetamol 500", batchNo: "PA-1", qty: 10, dispensedAt: "2026-12-26T06:00:00Z" }], messagesStopped: false }] },
    "GET /api/camps/C1/stock": { status: 200, body: { reconciliation: { campStoreId: "S9", lines: [] }, inTransit: { in: 0, back: 0 }, onHand: [{ itemId: "I1", itemName: "Amlodipine 5", onHand: 40 }], stores: [] } },
    "POST /api/camps/registrations/R1/dispense": { status: 201, body: { lines: [] } },
  });
  const user = userEvent.setup();
  renderWithProviders(<CampDay />);
  await user.click(await screen.findByRole("radio", { name: "Patients" }));
  await user.click(await screen.findByTestId("camp-patient-row"));
  expect(await screen.findByTestId("camp-given")).toHaveTextContent("Paracetamol 500 × 10 batch PA-1");
  await screen.findByText("Amlodipine 5 (40)");
  const picker = screen.getAllByRole("combobox").find((el) => el.textContent?.includes("Amlodipine 5 (40)"))!;
  await user.selectOptions(picker, "I1");
  await user.type(screen.getAllByPlaceholderText("Qty")[0]!, "5");
  await user.click(screen.getByTestId("camp-give"));
  await waitFor(() => expect(calls.some((c) => c.key === "POST /api/camps/registrations/R1/dispense")).toBe(true));
  expect(calls.find((c) => c.key === "POST /api/camps/registrations/R1/dispense")!.body).toEqual({ lines: [{ itemId: "I1", qty: 5 }] });
});

it("shows the camp's report against its cost (D10)", async () => {
  mockRoutes({
    "GET /api/auth/me": ME, "GET /api/camps/C1": DETAIL, "GET /api/camps/C1/roster": { status: 200, body: [] },
    "GET /api/camps/C1/report": { status: 200, body: {
      campId: "C1", registered: 120, highRisk: 9, booked: 64, passes: 70, visitedWithinPass: 31,
      revenue30Paise: 18_450_000, revenue90Paise: 26_000_000, revenue30Final: false, revenue90Final: false,
      medicinesCostPaise: 1_250_000, otherCostsPaise: 2_000_000, costs: [{ id: "K", label: "Tent and transport", amountPaise: 2_000_000, addedAt: "2026-12-26T10:00:00Z" }],
    } },
  });
  const user = userEvent.setup();
  renderWithProviders(<CampDay />);
  await user.click(await screen.findByRole("radio", { name: "Report" }));
  expect(await screen.findByTestId("rep-visited")).toHaveTextContent("31");
  expect(screen.getByTestId("rep-rev30")).toHaveTextContent("Revenue so far (30 days)₹1,84,500");
  expect(screen.getByTestId("rep-cost")).toHaveTextContent("₹32,500");
});
