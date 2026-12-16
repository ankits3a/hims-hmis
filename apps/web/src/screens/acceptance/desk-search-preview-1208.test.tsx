import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { AuthProvider } from "../../lib/auth";
import { setToken } from "../../lib/api";
import { router } from "../../router";
import "../../lib/i18n";

/**
 * ACCEPTANCE — issue #1208, spec docs/specs/1208-desk-one-search-preview.md (owner APPROVED
 * 2026-12-16): Desk One shows a preview of the selected search row in the left column before
 * "this is them", and going back from an opened file restores the search.
 *
 * Mounted at `/counter` (a seat that takes money, so dues and credit belong in the preview). Three
 * people share a name; each has their own detail, history, bookings, dues and credit routes.
 */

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
    guardian: { relation: "father", name: "Mohan Lal" },
  },
  {
    id: "p-3", uhid: "U00110399", name: "Ramesh Kumar Singh", phone: "9100000003",
    administrativeGender: "male", dob: "1975-02-01", isConfidential: false, hasPhoto: false,
    district: null, registeredOn: "2024-08-01T00:00:00.000Z", matchedOn: ["name"],
    guardian: null,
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

function mount(opts: { refuseHistoryFor?: string } = {}): void {
  calls.length = 0;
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

afterEach(() => { setToken(null); vi.unstubAllGlobals(); });

describe("#1208 — Desk One: preview a patient before \"this is them\"", () => {
  it("spec #1208 D1: two or more matches preview the top one with identity, address, visits, booking, dues and credit", async () => {
    mount();
    await search();
    await waitFor(() => expect(within(preview()).getByTestId("preview-visit-list")).toBeInTheDocument());
    const p = within(preview());
    expect(p.getByTestId("preview-name").textContent).toBe("Ramesh Kumar");
    expect(p.getByTestId("preview-who").textContent).toMatch(/\d+ y/);
    expect(p.getByTestId("preview-who").textContent).toContain("Male");
    expect(p.getByTestId("preview-who").textContent).toContain("9100000001");
    expect(p.getByTestId("preview-guardian").textContent).toContain("Sunil Kumar");
    await waitFor(() => expect(p.getByTestId("preview-address").textContent).toContain("12 Station Road"));
    expect(p.getByTestId("preview-address").textContent).toContain("Vaishali");
    expect(p.getAllByTestId("preview-visit").length).toBeGreaterThan(0);
    await waitFor(() => expect(p.getByTestId("preview-upcoming")).toBeInTheDocument());
    await waitFor(() => expect(p.getByTestId("preview-dues").textContent).toContain("450"));
    await waitFor(() => expect(p.getByTestId("preview-credit").textContent).toContain("120"));
  });

  it("spec #1208 D2: a click on the third row switches the preview to the third patient, and nobody is held (the left column shows only that preview)", async () => {
    mount();
    const user = await search();
    await waitFor(() => expect(within(preview()).getByTestId("preview-name").textContent).toBe("Ramesh Kumar"));
    await user.click(within(hitRows()[2]!).getByText("U00110399"));
    await waitFor(() => expect(within(preview()).getByTestId("preview-name").textContent).toBe("Ramesh Kumar Singh"));
    expect(screen.queryByTestId("complaint")).toBeNull();
    expect(screen.queryByTestId("d1-person-contact")).toBeNull();
    const rail = preview().closest("aside")!;
    expect(rail.textContent).not.toMatch(/nobody in hand/i);
    expect(rail.textContent).toContain("Ramesh Kumar Singh");
  });

  it("spec #1208 D3: the Down arrow moves the preview to the next row, and Enter opens that row's patient", async () => {
    mount();
    const user = await search();
    await waitFor(() => expect(within(preview()).getByTestId("preview-who").textContent).toContain("9100000001"));
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(within(preview()).getByTestId("preview-who").textContent).toContain("9100000002"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByTestId("d1-person-contact").textContent).toContain("9100000002"));
  });

  it("spec #1208 D4: at most 3 visits, newest first, each with date, department and doctor and no diagnosis", async () => {
    mount();
    await search();
    await waitFor(() => expect(within(preview()).getAllByTestId("preview-visit")).toHaveLength(3));
    const rows = within(preview()).getAllByTestId("preview-visit").map((r) => r.textContent ?? "");
    expect(rows[0]).toContain("Cardiology");
    expect(rows[0]).toContain("Verma");
    expect(rows[1]).toContain("ENT");
    expect(rows[1]).toContain("Mishra");
    expect(rows[2]).toContain("Dermatology");
    expect(rows[2]).toContain("Paul");
    for (const r of rows) expect(r).toMatch(/\d/);
    expect(preview().textContent).not.toContain("diabetes");
    expect(preview().textContent).not.toContain("E11");
  });

  it("spec #1208 D5: missing data reads as plain words, never a blank", async () => {
    mount();
    const user = await search();
    await user.click(within(hitRows()[2]!).getByText("U00110399"));
    await waitFor(() => expect(within(preview()).getByTestId("preview-visits-none")).toBeInTheDocument());
    const p = within(preview());
    expect(p.getByTestId("preview-guardian").textContent).toBe("no guardian on file");
    expect(p.getByTestId("preview-visits-none").textContent).toBe("no visits yet");
    await waitFor(() => expect(p.getByTestId("preview-upcoming-none").textContent).toBe("none booked"));
    await waitFor(() => expect(p.getByTestId("preview-address").textContent).toBe("no address on file"));
  });

  it("spec #1208 D6: after \"this is them\" and back, the search box holds the same text and the same results", async () => {
    mount();
    const user = await search();
    await user.click(within(hitRows()[1]!).getByRole("button", { name: /this is them/i }));
    await waitFor(() => expect(screen.getByTestId("complaint")).toBeInTheDocument());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(hitRows()).toHaveLength(3));
    expect((screen.getByPlaceholderText("mobile · name · UHID") as HTMLInputElement).value).toBe("Ramesh");
    expect(hitRows().map((r) => within(r).getByText(/^U00/).textContent))
      .toEqual(["U00110012", "U00110217", "U00110399"]);
  });

  it("spec #1208 D7: a 403 on the patient's history leaves no visit, booking or money data in the preview", async () => {
    mount({ refuseHistoryFor: "p-1" });
    await search();
    await waitFor(() => expect(calls).toContain("GET /api/opd/patients/p-1/timeline"));
    await waitFor(() => expect(within(preview()).getByTestId("preview-refused")).toBeInTheDocument());
    // let every other read land before asserting what is NOT shown
    await waitFor(() => expect(calls).toContain("GET /api/pharmacy/patients/p-1/credit"));
    await new Promise((r) => setTimeout(r, 50));
    const p = within(preview());
    expect(p.getByTestId("preview-name").textContent).toBe("Ramesh Kumar");
    for (const id of ["preview-visit-list", "preview-visit", "preview-visits-none", "preview-upcoming", "preview-upcoming-none", "preview-dues", "preview-credit"]) {
      expect(p.queryByTestId(id)).toBeNull();
    }
    expect(preview().textContent).not.toMatch(/Cardiology|₹/);
  });

  it("spec #1208 D8: clearing the search box removes the preview", async () => {
    mount();
    const user = await search();
    await waitFor(() => expect(screen.getByTestId("search-preview")).toBeInTheDocument());
    await user.clear(screen.getByPlaceholderText("mobile · name · UHID"));
    await waitFor(() => expect(screen.queryByTestId("search-preview")).toBeNull());
    expect(screen.getByText(/nobody in hand/i)).toBeInTheDocument();
  });

  it("spec #1208 D9: while a preview shows the left column has no Your day, To collect or keys; they return when the box is cleared", async () => {
    mount();
    const user = await search();
    await waitFor(() => expect(screen.getByTestId("search-preview")).toBeInTheDocument());
    const rail = (): HTMLElement => screen.getByTestId("desk-one").querySelector("aside")!;
    // the to-collect read has landed, so its absence below is the preview's doing
    await waitFor(() => expect(calls).toContain("GET /api/billing/to-collect"));
    expect(within(rail()).queryByTestId("to-collect")).toBeNull();
    expect(rail().textContent).not.toMatch(/your day/i);
    expect(within(rail()).queryByText(/^keys$/i)).toBeNull();
    await user.clear(screen.getByPlaceholderText("mobile · name · UHID"));
    await waitFor(() => expect(screen.queryByTestId("search-preview")).toBeNull());
    await waitFor(() => expect(within(rail()).getByTestId("to-collect")).toBeInTheDocument());
    expect(rail().textContent).toMatch(/your day/i);
    expect(within(rail()).getByText(/^keys$/i)).toBeInTheDocument();
  });
});
