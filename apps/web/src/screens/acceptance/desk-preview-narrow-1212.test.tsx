import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { AuthProvider } from "../../lib/auth";
import { setToken } from "../../lib/api";
import { router } from "../../router";
import en from "../../locales/en.json";
import hi from "../../locales/hi.json";
import "../../lib/i18n";

/**
 * ACCEPTANCE — issue #1212, spec docs/specs/1212-desk-preview-narrow.md (owner APPROVED 2026-12-16):
 * the #1208 search preview on the NARROW Desk One (it opens under the tapped row), and guardian
 * relations that never print raw. Fixtures are #1208's, with p-2's guardian a "son" and p-3's an
 * unlisted "nephew".
 *
 * jsdom has no `matchMedia`, so the wide desk is the default; `viewport(true)` answers like a phone,
 * the same way `desk-one/phone.test.tsx` does.
 */

function viewport(phone: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: phone
      ? (query: string) => ({
        matches: /max-width/.test(query), media: query, onchange: null,
        addEventListener: () => undefined, removeEventListener: () => undefined,
        addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
      })
      : undefined,
  });
}

type Reply = { status: number; body: unknown };
type Route = unknown | ((url: string) => unknown);

const DAY = 86_400_000;
/** A booking a few days ahead of the REAL clock — `upcomingOf` reads today, so the fixture must too. */
const AHEAD = new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10);

const HITS = [
  {
    id: "p-1", uhid: "U00110012", name: "Ramesh Kumar", phone: "9100000001",
    administrativeGender: "male", dob: "1984-01-01", isConfidential: false, hasPhoto: false,
    district: "Vaishali", registeredOn: "2020-12-01T00:00:00.000Z", matchedOn: ["name"],
    guardian: { relation: "father", name: "Sunil Kumar" },
  },
  {
    id: "p-2", uhid: "U00110217", name: "Ramesh Kumar", phone: "9100000002",
    administrativeGender: "male", dob: "1990-06-01", isConfidential: false, hasPhoto: false,
    district: "Muzaffarpur", registeredOn: "2022-03-01T00:00:00.000Z", matchedOn: ["name"],
    guardian: { relation: "son", name: "Vikas" },
  },
  {
    id: "p-3", uhid: "U00110399", name: "Ramesh Kumar Singh", phone: "9100000003",
    administrativeGender: "male", dob: "1975-02-01", isConfidential: false, hasPhoto: false,
    district: null, registeredOn: "2024-08-01T00:00:00.000Z", matchedOn: ["name"],
    guardian: { relation: "nephew", name: "Raju" },
  },
];

const DETAIL: Record<string, unknown> = {
  "p-1": { addressLine: "12 Station Road", district: "Vaishali", stateName: "Bihar", pincode: "844101" },
  "p-2": { addressLine: "Ward 4, Kanti", district: "Muzaffarpur", stateName: "Bihar", pincode: "843109" },
  "p-3": { addressLine: null, district: null, stateName: null, pincode: null },
};

function visit(id: string, date: string, dept: string, doctor: string): unknown {
  return {
    encounterId: id, serviceDate: date, openedAt: `${date}T04:00:00.000Z`, status: "completed", visitType: "new",
    doctorId: `doc-${id}`, doctorName: doctor, departmentId: `d-${id}`, departmentName: dept,
    diagnosis: "Type 2 diabetes mellitus", icd10Code: "E11", prescriptionLineCount: 2, dangerFlagged: false,
  };
}

/** p-1 has FIVE visits, sent out of order: the preview must pick the newest three. */
const TIMELINE: Record<string, unknown[]> = {
  "p-1": [
    visit("e-a", "2026-03-02", "Orthopaedics", "Dr. Anil Rao"),
    visit("e-b", "2026-11-20", "Cardiology", "Dr. Verma"),
    visit("e-c", "2025-12-01", "General Medicine", "Dr. Sinha"),
    visit("e-d", "2026-09-14", "ENT", "Dr. Mishra"),
    visit("e-e", "2026-06-30", "Dermatology", "Dr. Paul"),
  ],
  "p-2": [visit("e-f", "2026-10-05", "Ophthalmology", "Dr. Jha")],
  "p-3": [],
};

function booking(patientId: string): unknown[] {
  if (patientId === "p-3") return [];
  return [{
    id: `a-${patientId}`, patientId, doctorId: "doc-1", departmentId: "d-1", serviceDate: AHEAD,
    slotStart: `${AHEAD}T05:30:00.000Z`, slotEnd: `${AHEAD}T05:40:00.000Z`, status: "booked", source: "desk",
    note: null, encounterId: null, rescheduledToId: null, rescheduledFromId: null, cancelReason: null, leaveId: null,
    bookedBy: "u1", bookedAt: "2026-01-01T00:00:00.000Z", updatedBy: "u1", updatedAt: "2026-01-01T00:00:00.000Z",
  }];
}

function credit(paise: number): unknown {
  return {
    totalAvailablePaise: paise, availablePaise: paise, totalNetPaise: paise, notes: [],
    refundAwaitingApprovalPaise: 0, refundApprovedUnpaidPaise: 0, refunds: [],
  };
}

const calls: string[] = [];

function mount(opts: { refuseHistoryFor?: string; phone?: boolean } = {}): void {
  calls.length = 0;
  viewport(opts.phone === true);
  const routes: Record<string, Route> = {
    "GET /api/auth/me": {
      actor: { type: "user", id: "u1" },
      permissions: {
        hospital: [
          "opd.visits.open", "opd.visits.read", "opd.appointments.read", "patients.read", "patients.register",
          "billing.invoice.issue", "billing.invoice.read",
        ],
        scoped: { department: {}, floor: {} },
      },
    },
    "GET /api/ops/mode": { mode: "commissioning" },
    "GET /api/alerts": { items: [] },
    "GET /api/patients/search": { items: HITS },
    "GET /api/patients/abha/capability": { configured: false, canRecord: true, canCreate: false, canVerify: false, reason: "t" },
    "GET /api/opd/config": { flow: "queue_first_token_first", locked: false },
    "GET /api/opd/departments": { items: [{ id: "d-1", name: "Cardiology", code: "CARD" }] },
    "GET /api/opd/queues/summary": { items: [] },
    "GET /api/opd/continuity": { anchor: null },
    "GET /api/billing/session/current": { session: null },
    "GET /api/me/desk": { stats: [] },
    "GET /api/billing/to-collect": { items: [] },
    "GET /api/opd/appointments": (url: string): unknown => {
      const id = new URL(url, "http://x").searchParams.get("patientId") ?? "";
      return { items: booking(id) };
    },
  };
  for (const hit of HITS) {
    const id = hit.id;
    routes[`GET /api/patients/${id}`] = {
      patient: { id, uhid: hit.uhid, name: hit.name, dob: hit.dob, phone: hit.phone, ...(DETAIL[id] as object) },
    };
    routes[`GET /api/patients/${id}/photo`] = null;
    routes[`GET /api/opd/patients/${id}/timeline`] = opts.refuseHistoryFor === id
      ? { status: 403, body: { code: "forbidden", message: "permission opd.visits.read required" } } satisfies Reply
      : { items: TIMELINE[id] };
    routes[`GET /api/billing/patients/${id}/dues`] = {
      items: id === "p-1" ? [{
        invoiceId: "inv-1", invoiceNo: "I-1", patientId: id, name: hit.name, restricted: false, alias: null,
        netPayablePaise: 45_000, outstandingPaise: 45_000,
      }] : [],
    };
    routes[`GET /api/pharmacy/patients/${id}/credit`] = credit(id === "p-1" ? 12_000 : 0);
  }
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
    calls.push(key);
    if (!(key in routes)) return new Response("{}", { status: 404 });
    const value = routes[key];
    const out = typeof value === "function" ? (value as (u: string) => unknown)(url) : value;
    if (out === null) return new Response(null, { status: 204 });
    if (typeof out === "object" && "status" in out && "body" in out) {
      const r = out as Reply;
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(out), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  setToken("t-1");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <RouterProvider router={router} history={createMemoryHistory({ initialEntries: ["/counter"] })} />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

async function search(term = "Ramesh"): Promise<ReturnType<typeof userEvent.setup>> {
  await act(async () => { await router.navigate({ to: "/counter" }); });
  await waitFor(() => expect(screen.getByTestId("desk-one")).toBeInTheDocument());
  const user = userEvent.setup({ delay: null });
  await user.type(screen.getByPlaceholderText("mobile · name · UHID"), term);
  await waitFor(() => expect(hitRows()).toHaveLength(3));
  return user;
}

/** The result rows: each is the parent of its own "this is them" button. */
function hitRows(): HTMLElement[] {
  return screen.queryAllByRole("button", { name: /this is them/i }).map((b) => b.parentElement!);
}

function preview(): HTMLElement {
  return screen.getByTestId("search-preview");
}

afterEach(() => { setToken(null); vi.unstubAllGlobals(); viewport(false); });

const inlines = (): HTMLElement[] => screen.queryAllByTestId("inline-preview");
/** Tap a row's body (its UHID), not its button. */
async function tap(user: ReturnType<typeof userEvent.setup>, i: number): Promise<void> {
  await user.click(within(hitRows()[i]!).getByText(/^U00/));
}

describe("#1212 — the search preview on the narrow desk, and guardian relation wording", () => {
  it("spec #1212 D1: on the narrow layout a tap on a row shows address, visits, next appointment, dues and credit under that row", async () => {
    mount({ phone: true });
    const user = await search();
    await tap(user, 0);
    const row = hitRows()[0]!;
    await waitFor(() => expect(within(row).getByTestId("inline-preview")).toBeInTheDocument());
    const p = within(within(row).getByTestId("inline-preview"));
    await waitFor(() => expect(p.getByTestId("preview-address").textContent).toContain("12 Station Road"));
    await waitFor(() => expect(p.getAllByTestId("preview-visit")).toHaveLength(3));
    await waitFor(() => expect(p.getByTestId("preview-upcoming")).toBeInTheDocument());
    await waitFor(() => expect(p.getByTestId("preview-dues").textContent).toContain("450"));
    await waitFor(() => expect(p.getByTestId("preview-credit").textContent).toContain("120"));
    // what the row already says is not repeated
    expect(p.queryByTestId("preview-name")).toBeNull();
    expect(p.queryByTestId("preview-who")).toBeNull();
    expect(p.queryByTestId("preview-guardian")).toBeNull();
  });

  it("spec #1212 D2: a tap on a second row moves the one open preview there; a tap on the open row closes it", async () => {
    mount({ phone: true });
    const user = await search();
    await tap(user, 0);
    await waitFor(() => expect(within(hitRows()[0]!).getByTestId("inline-preview")).toBeInTheDocument());
    await tap(user, 1);
    await waitFor(() => expect(within(hitRows()[1]!).getByTestId("inline-preview")).toBeInTheDocument());
    expect(inlines()).toHaveLength(1);
    expect(within(hitRows()[0]!).queryByTestId("inline-preview")).toBeNull();
    await tap(user, 1);
    await waitFor(() => expect(inlines()).toHaveLength(0));
  });

  it("spec #1212 D3: on the narrow layout no preview is open when results arrive", async () => {
    mount({ phone: true });
    await search();
    await new Promise((r) => setTimeout(r, 400));
    expect(inlines()).toHaveLength(0);
    expect(screen.queryByTestId("search-preview")).toBeNull();
    expect(calls.filter((c) => c.includes("/timeline"))).toEqual([]);
  });

  it("spec #1212 D4: on the narrow layout \"this is them\" opens that patient without a preview first", async () => {
    mount({ phone: true });
    const user = await search();
    await user.click(within(hitRows()[2]!).getByRole("button", { name: /this is them/i }));
    expect(inlines()).toHaveLength(0);
    await waitFor(() => expect(screen.getByTestId("d1-person-contact").textContent).toContain("9100000003"));
    expect(inlines()).toHaveLength(0);
  });

  it("spec #1212 D5: on the wide layout the preview stays in the left column and none renders in the result list", async () => {
    mount();
    const user = await search();
    await waitFor(() => expect(screen.getByTestId("search-preview").closest("aside")).not.toBeNull());
    expect(inlines()).toHaveLength(0);
    await tap(user, 1);
    await waitFor(() => expect(within(screen.getByTestId("search-preview")).getByTestId("preview-who").textContent).toContain("9100000002"));
    expect(inlines()).toHaveLength(0);
  });

  it("spec #1212 D6: a \"son\" reads \"Son\" in the search row, the preview and the opened file, with a Hindi label; an unlisted relation is capitalised", async () => {
    mount();
    const user = await search();
    expect(within(hitRows()[1]!).getByTestId("hit-guardian").textContent).toContain("Son:");
    expect(within(hitRows()[2]!).getByTestId("hit-guardian").textContent).toContain("Nephew:");
    await tap(user, 1);
    await waitFor(() => expect(within(screen.getByTestId("search-preview")).getByTestId("preview-guardian").textContent).toContain("Son:"));
    await user.click(within(hitRows()[1]!).getByRole("button", { name: /this is them/i }));
    await waitFor(() => expect(screen.getByTestId("d1-person-guardian").textContent).toContain("Son:"));
    const enG = en.registrationCounter.find.guardian as Record<string, string>;
    const hiG = hi.registrationCounter.find.guardian as Record<string, string>;
    expect(enG.son).toBe("Son");
    expect(hiG.son).toBeTruthy();
    expect(hiG.son).not.toBe("Son");
  });
});
