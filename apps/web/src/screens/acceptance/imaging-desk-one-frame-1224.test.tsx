import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { AuthProvider } from "../../lib/auth";
import { setToken } from "../../lib/api";
import { router } from "../../router";

/**
 * ACCEPTANCE — issue #1224, spec docs/specs/1224-imaging-desk-one-frame.md (owner APPROVED 2026-12-22), imaging
 * redesign U1 (#1223, ruling 0111 "follow OPD desk one UI", precedent 0032): every imaging station wears Desk One's
 * frame — the 46px header row (wordmark, workspaces, Admin, status pills, clock, F8, one "late" pill), the left rail
 * (the day, or the patient and the flow strip), the centre (search and the list, or the one step in hand) and the
 * bottom dock (the copilot). The station's views are chips over the list and entries in F8, not header links.
 *
 * Every check mounts the APPLICATION's router (not a stub route), because what is under test is what an imaging
 * address draws, end to end, for a person holding a real role's grants (`seed-roles.ts`).
 *
 * The ids the frame provides: `imaging-frame` (the `.d1` root, `data-workspace`), `ws-to-front|scan|report`,
 * `ws-admin`, `imaging-late` / `imaging-late-list`, `imaging-f8` / `imaging-palette` with `palette-<station>` and
 * `palette-<station>-<view>`, `imaging-rail` / `imaging-flow`, `imaging-dock`. The #1087 ids stay
 * (`station-shell` + `data-station`, the "Stations" navigation, the `*-view-*` chips).
 *
 * Dates: nothing here pins a calendar day. "Yesterday" is `Date.now()` less 24 hours, read in IST.
 */
type Reply = { status: number; body: unknown };
const calls: { key: string; body: unknown }[] = [];
function mockRoutes(hospital: string[], handlers: Record<string, Reply> = {}): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const key = `${init?.method ?? "GET"} ${raw.split("?")[0]!}`;
    const body = init?.body === undefined || init.body === null ? undefined : JSON.parse(String(init.body));
    calls.push({ key, body });
    if (key === "GET /api/auth/me") {
      return new Response(JSON.stringify({ actor: { type: "user", id: "u-1" }, permissions: { hospital, scoped: { department: {}, floor: {} } } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const reply = handlers[key];
    if (reply === undefined) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }));
}

/** The application's route tree at `path`; each mount gets its own router over the SAME tree (see #1087's note). */
let app: typeof router;
function openAt(path: string, hospital: string[], handlers: Record<string, Reply> = {}): void {
  window.scrollTo = (): void => {};
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
  mockRoutes(hospital, handlers);
  setToken("t-1");
  app = createRouter({ routeTree: router.routeTree, history: createMemoryHistory({ initialEntries: [path] }) }) as unknown as typeof router;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <RouterProvider router={app} />
      </AuthProvider>
    </QueryClientProvider>,
  );
}
function unmount(): void {
  cleanup();
  vi.unstubAllGlobals();
}

/** `seed-roles.ts`'s `radiology_receptionist`, as granted. */
const RECEPTIONIST = [
  "radiology.orders.place", "radiology.schedule", "radiology.checkin", "radiology.display.read", "radiology.worklist.read",
  "radiology.bill_decisions.manage", "radiology.definitions.read", "orders.place", "orders.read", "patients.register",
  "patients.read", "billing.invoice.issue", "billing.invoice.read", "billing.receipt.record", "billing.session.own",
];
/** `seed-roles.ts`'s `radiographer`. */
const RADIOGRAPHER = [
  "radiology.worklist.read", "radiology.checkin", "radiology.gates.satisfy", "radiology.acquire", "radiology.contrast.record",
  "radiology.reports.read", "radiology.definitions.read", "pcpndt.form_f.read", "radiology.mwl.read", "radiology.pacs.reconcile",
  "aerb.doses.read",
];
/** `seed-roles.ts`'s `radiology_resident`: a reporter who acquires nothing. */
const REPORTER = [
  "radiology.worklist.read", "radiology.reports.write", "radiology.reports.sign", "radiology.reports.read",
  "radiology.criticals.ack", "radiology.definitions.read",
];
/** A holder of every imaging station: the three roles above plus Ultrasound, Radiation safety, Setup and Supervisor. */
const EVERYTHING = [...new Set([
  ...RECEPTIONIST, ...RADIOGRAPHER, ...REPORTER,
  "pcpndt.form_f.write", "aerb.registers.read", "aerb.incidents.read", "radiology.devices.manage",
  "radiology.definitions.manage", "radiology.gates.override",
])];

/** ULID-shaped ids: the reading room's `?study=` takes nothing else. */
const STUDY = "01J9Z8X7W6V5T4S3R2Q1P0N9M8";
const OTHER = "01J9Z8X7W6V5T4S3R2Q1P0N9M9";

const NOW = Date.now();
const iso = (minsFromNow: number): string => new Date(NOW + minsFromNow * 60_000).toISOString();

/* ── the reading room (copied in shape from spec #1082's fixtures) ── */
const READ_ROW = {
  studyId: STUDY, accessionNo: "X2612220001", status: "acquired", priority: "routine", studyTypeCode: "XR-CHEST",
  studyTypeName: "X-ray chest", modality: "xr", bodyPart: "chest", patientId: "P1", patientName: "Asha Devi",
  patientSex: "female", patientAge: 30, restricted: false, formFRequired: false, acquiredAt: iso(-60),
  tatClass: "opd", targetMinutes: 1440, dueAt: iso(1380), reportState: "none", readingBy: null,
};
const READ_NEXT = { ...READ_ROW, studyId: OTHER, accessionNo: "X2612220002", patientId: "P2", patientName: "Kamla Devi" };
const READ_CTX = {
  studyId: STUDY, accessionNo: "X2612220001", status: "acquired", priority: "routine", studyTypeCode: "XR-CHEST",
  studyTypeName: "X-ray chest", modality: "xr", laterality: "na", bedsideLocation: null, acquiredAt: iso(-60),
  tatClass: "opd", targetMinutes: 1440, dueAt: iso(1380), clinicalQuestion: "Cough three weeks",
  referrer: { doctorCode: "DR-0114", department: "General Medicine" },
  patient: { id: "P1", name: "Asha Devi", uhid: "HMS-00000001-5", sex: "female", age: 30, flags: [] },
  priors: [], cumulativeDlp12m: null, canOpenImages: false,
  templates: [{
    key: "xr", name: "X-ray", governed: false,
    sections: [
      { key: "technique", label: "Technique", normal: null },
      { key: "findings", label: "Findings", normal: null },
      { key: "impression", label: "Impression", normal: null },
    ],
    macros: [], coded: [],
  }],
  defaultTemplateKey: "xr", working: null, signed: null, readingBy: null, proposal: null,
};
/** The two pre-sign findings the 2026-12-16 review saw on screen with their rule codes. */
const CHECKS = {
  findings: [
    { code: "impression_required", level: "refuse", words: "The report needs an impression." },
    { code: "prior_not_compared", level: "warn", words: "A prior study exists and the report does not compare it." },
  ],
  signable: false,
};
const READING: Record<string, Reply> = {
  "GET /api/radiology/reading/worklist": { status: 200, body: { rows: [READ_ROW, READ_NEXT] } },
  [`GET /api/radiology/reading/studies/${STUDY}`]: { status: 200, body: { study: READ_CTX } },
  [`POST /api/radiology/reading/studies/${STUDY}/claim`]: { status: 201, body: { claimed: true, heldBy: null, previousReaderId: null } },
  [`POST /api/radiology/studies/${STUDY}/reports/checks`]: { status: 200, body: CHECKS },
  [`POST /api/radiology/studies/${STUDY}/reports/propose`]: { status: 201, body: null },
  "GET /api/copilot/notice": { status: 200, body: { seen: true } },
};

/* ── the desk: one checked-in study waiting 45 min, one booking 60 min late, two no-shows to rebook ── */
const DESK_ROW = {
  studyId: "D1", accessionNo: "X2612220101", status: "checked_in", priority: "routine", studyTypeCode: "XR-CHEST",
  studyTypeName: "X-ray chest", scheduledAt: iso(-50), deviceResourceId: "dev-1", encounterNo: "E-1", patientId: "P3",
  patientName: "Ravi Kumar", formFRequired: false, restricted: false, createdAt: iso(-90), checkedInAt: iso(-45),
  uhid: "HMS-00000003-1", ageYears: 41, sex: "male",
};
const DESK_LATE = {
  ...DESK_ROW, studyId: "D2", accessionNo: "X2612220102", status: "scheduled", scheduledAt: iso(-60), checkedInAt: null,
  encounterNo: "E-2", patientId: "P4", patientName: "Sunita Kumari", uhid: "HMS-00000004-2",
};
/** Yesterday is `Date.now()` less 24 hours: in IST (no daylight saving) that is always the calendar day before. */
const YESTERDAY_MS = NOW - 24 * 3_600_000;
const NO_SHOW_YESTERDAY = {
  studyId: "N1", accessionNo: "X2612210201", studyTypeCode: "XR-CHEST", patientId: "P5", patientName: "Meena Devi",
  encounterNo: "E-5", missedAt: new Date(YESTERDAY_MS).toISOString(), paid: false, goodUntil: iso(60 * 24 * 7),
};
/** Missed "now": the same IST day as the render for any run that does not straddle midnight to the millisecond. */
const NO_SHOW_TODAY = {
  ...NO_SHOW_YESTERDAY, studyId: "N2", accessionNo: "X2612220202", patientId: "P6", patientName: "Gita Devi",
  encounterNo: "E-6", missedAt: new Date(NOW).toISOString(),
};
const DEVICE = { id: "dev-1", code: "XR-1", name: "X-ray room 1", modality: "xr", room: "R-1", portable: false, status: "active", ionising: true, licensedNow: true };
const DESK: Record<string, Reply> = {
  "GET /api/radiology/worklist": { status: 200, body: { rows: [DESK_ROW, DESK_LATE] } },
  "GET /api/radiology/devices": { status: 200, body: { devices: [DEVICE] } },
  "GET /api/radiology/desk/no-shows": { status: 200, body: { rows: [NO_SHOW_YESTERDAY, NO_SHOW_TODAY] } },
  "GET /api/copilot/notice": { status: 200, body: { seen: true } },
};

/* ── the prep bay: one study with a kidney gate open ── */
const PREP_ROW = {
  studyId: "R1", accessionNo: "X2612220301", priority: "routine", studyTypeCode: "CT-ABD", scheduledAt: iso(-20),
  checkedInAt: iso(-15), deviceCode: "CT-1", patientId: "P7", patientName: "Lalita Devi", restricted: false,
  openPrep: ["renal_function"], openRoom: [], asked: [], uhid: "HMS-00000007-3", ageYears: 52, sex: "female",
  studyTypeName: "CT abdomen with contrast",
};
const PREP: Record<string, Reply> = {
  "GET /api/radiology/prep": { status: 200, body: { rows: [PREP_ROW] } },
  "GET /api/copilot/notice": { status: 200, body: { seen: true } },
};
const ROOM: Record<string, Reply> = {
  "GET /api/radiology/devices": { status: 200, body: { devices: [DEVICE] } },
  "GET /api/radiology/portable/round": { status: 200, body: { rows: [] } },
  "GET /api/copilot/notice": { status: 200, body: { seen: true } },
};

/** The frame's root, or null: the `.d1` element with the imaging-frame id. */
const frame = (): HTMLElement | null => {
  const el = screen.queryByTestId("imaging-frame");
  return el !== null && el.classList.contains("d1") ? el : null;
};
/** The station-shell header, menu, list drawer, right column and clocks box (#1224 D1/D5 remove every one). */
const OLD_SHELL_IDS = ["station-menu", "station-command", "station-list-toggle", "station-right", "station-clocks-toggle"];
/** Every station link and station view chip the code draws today, by test id. */
const VIEW_OR_STATION = /^(?:(?:desk|room|read|setup|usg|hod)-view-|aerb-tab-|station-(?:to|menu)-|desk-hall-display$)/;

beforeEach(() => { calls.length = 0; });
afterEach(() => { setToken(null); vi.unstubAllGlobals(); });

it("spec #1224 D1: every imaging station renders inside Desk One's frame, with no app bar, no station-shell header or menu, and no right column", async () => {
  const stations: [string, string, Record<string, Reply>][] = [
    ["/radiology/reception", "desk", DESK],
    ["/radiology/prep", "prep", PREP],
    ["/radiology/room", "room", ROOM],
    ["/radiology/read", "read", READING],
    ["/radiology/radiation-safety", "safety", {}],
  ];
  const seen: string[] = [];
  for (const [path, key, handlers] of stations) {
    openAt(path, EVERYTHING, handlers);
    const shell = await screen.findByTestId("station-shell");
    expect(shell).toHaveAttribute("data-station", key);
    const root = frame();
    seen.push(`${key}: frame=${root === null ? "absent" : "d1"}${root !== null && !root.contains(shell) ? " (station outside it)" : ""}`
      + `${document.querySelector("header.shell") === null ? "" : " app-bar"}`
      + OLD_SHELL_IDS.filter((id) => screen.queryByTestId(id) !== null).map((id) => ` ${id}`).join("")
      + (document.querySelector(".st-top") === null ? "" : " st-top"));
    unmount();
  }
  expect(seen.join("\n")).toBe(stations.map(([, key]) => `${key}: frame=d1`).join("\n"));
});

it("spec #1224 D2: the header holds the workspaces, Admin for its holders, at most 3 pills, the clock, late and F8, and no station link or view", async () => {
  openAt("/radiology/reception", EVERYTHING, DESK);
  await screen.findByTestId("station-shell");
  await waitFor(() => expect(frame()).not.toBeNull());
  const root = frame()!;
  expect(root).toHaveAttribute("data-workspace", "front");
  const top = root.querySelector<HTMLElement>(".top");
  expect(top).not.toBeNull();
  const head = within(top!);
  const ws = head.getByRole("navigation", { name: "Workspaces" });
  expect(within(ws).getByTestId("ws-to-front")).toHaveAttribute("aria-current", "page");
  expect(within(ws).getByTestId("ws-to-scan")).not.toHaveAttribute("aria-current");
  expect(within(ws).getByTestId("ws-to-report")).not.toHaveAttribute("aria-current");
  expect(head.getByTestId("ws-admin")).toBeInTheDocument();
  expect(head.getByTestId("imaging-f8").textContent).toMatch(/command/i);
  expect(head.getByTestId("imaging-f8").textContent).toContain("F8");
  expect(head.getByTestId("imaging-late")).toBeInTheDocument();
  expect(top!.textContent).toContain("IMAGING");
  expect(top!.textContent).toMatch(/\b\d{2}:\d{2}\b/);
  /* The status pills: every `.pill` in the row that is not a workspace, Admin, late or F8. */
  const known = /^(?:ws-|imaging-late$|imaging-f8$)/;
  const pills = [...top!.querySelectorAll<HTMLElement>(".pill")].filter((p) => !known.test(p.dataset.testid ?? ""));
  expect(pills.length).toBeLessThanOrEqual(3);
  /* No station link and no station view in the header. */
  expect(head.queryByRole("navigation", { name: "Stations" })).toBeNull();
  const inHeader = [...top!.querySelectorAll<HTMLElement>("[data-testid]")].map((e) => e.dataset.testid!).filter((id) => VIEW_OR_STATION.test(id));
  expect(inHeader).toEqual([]);
  unmount();

  /* A receptionist's grants open only Front desk: one workspace, no Admin. */
  openAt("/radiology/reception", RECEPTIONIST, DESK);
  await screen.findByTestId("station-shell");
  await waitFor(() => expect(frame()).not.toBeNull());
  const top2 = within(frame()!.querySelector<HTMLElement>(".top")!);
  await waitFor(() => expect(top2.getByTestId("ws-to-front")).toHaveAttribute("aria-current", "page"));
  expect(top2.queryByTestId("ws-to-scan")).toBeNull();
  expect(top2.queryByTestId("ws-to-report")).toBeNull();
  expect(top2.queryByTestId("ws-admin")).toBeNull();
});

it("spec #1224 D3: the diary and the portable round open from their chips over the list and from F8 (key and button) at the same address; an old address opens the same view in the frame", async () => {
  const user = userEvent.setup();

  /* The chip: in the centre, over the list, not in the header. */
  openAt("/radiology/reception", RECEPTIONIST, DESK);
  await screen.findByTestId("station-shell");
  const chip = await screen.findByTestId("desk-view-diary");
  expect(screen.getByRole("main").contains(chip)).toBe(true);
  await user.click(chip);
  await waitFor(() => expect(app.state.location.pathname).toBe("/radiology/reception"));
  expect(app.state.location.search).toEqual({ view: "diary" });
  unmount();

  /* F8, the button: the imaging palette offers the view and lands on the same address. */
  openAt("/radiology/reception", RECEPTIONIST, DESK);
  await screen.findByTestId("station-shell");
  await user.click(await screen.findByTestId("imaging-f8"));
  const palette = await screen.findByTestId("imaging-palette");
  expect(within(palette).getByTestId("palette-desk")).toBeInTheDocument();
  expect(within(palette).getByTestId("palette-reports")).toBeInTheDocument();
  await user.click(within(palette).getByTestId("palette-desk-diary"));
  await waitFor(() => expect(app.state.location.search).toEqual({ view: "diary" }));
  expect(app.state.location.pathname).toBe("/radiology/reception");
  unmount();

  /* F8, the key: the rooms' portable round. */
  openAt("/radiology/room", RADIOGRAPHER, ROOM);
  await screen.findByTestId("station-shell");
  await waitFor(() => expect(frame()).not.toBeNull());
  fireEvent.keyDown(window, { key: "F8" });
  const palette2 = await screen.findByTestId("imaging-palette");
  await user.click(within(palette2).getByTestId("palette-room-portable"));
  await waitFor(() => expect(app.state.location.pathname).toBe("/radiology/room"));
  expect(app.state.location.search).toEqual({ view: "portable" });
  expect(await screen.findByTestId("room-view-portable")).toHaveAttribute("aria-current", "page");
  unmount();

  /* An old address: the classic report page opens that study in the reading room, inside the frame. */
  openAt(`/radiology/studies/${STUDY}/report`, REPORTER, READING);
  await waitFor(() => expect(app.state.location.pathname).toBe("/radiology/read"));
  expect(app.state.location.search).toEqual({ study: STUDY });
  const shell = await screen.findByTestId("station-shell");
  expect(shell).toHaveAttribute("data-station", "read");
  await waitFor(() => expect(frame()).not.toBeNull());
  expect(frame()!.contains(shell)).toBe(true);
  expect(frame()).toHaveAttribute("data-workspace", "report");
});

it("spec #1224 D4: nobody in hand fills the centre with search and the list; a patient in hand is in the rail with the flow strip and the step alone in the centre; Esc returns to the list", async () => {
  openAt("/radiology/read", REPORTER, READING);
  await screen.findByTestId("station-shell");
  const listIn = (el: HTMLElement): Element | null => el.querySelector('[data-testid="reading-worklist"], [data-testid="reading-list"]');

  /* Nobody in hand. */
  const rail = await screen.findByTestId("imaging-rail");
  expect(rail.tagName).toBe("ASIDE");
  expect(rail).toHaveClass("rail");
  const main = screen.getByRole("main");
  await waitFor(() => expect(listIn(main)).not.toBeNull());
  expect(within(main).getByRole("searchbox")).toBeInTheDocument();
  expect(within(rail).queryByTestId("imaging-flow")).toBeNull();
  expect(rail.textContent).not.toContain("Asha Devi");
  unmount();

  /* A study in hand. */
  openAt(`/radiology/read?study=${STUDY}`, REPORTER, READING);
  await screen.findByTestId("station-shell");
  const rail2 = await screen.findByTestId("imaging-rail");
  await waitFor(() => expect(rail2.textContent).toContain("Asha Devi"));
  expect(rail2.textContent).toContain("HMS-00000001-5");
  const flow = within(rail2).getByTestId("imaging-flow");
  expect(flow.textContent).toMatch(/desk[\s\S]*prep[\s\S]*scan[\s\S]*read[\s\S]*handed over/i);
  const current = flow.querySelector('[aria-current="step"]');
  expect(current?.textContent).toMatch(/read/i);
  const main2 = screen.getByRole("main");
  await waitFor(() => expect(within(main2).getByTestId("report-workspace")).toBeInTheDocument());
  expect(listIn(main2)).toBeNull();

  /* Esc puts the patient down and the list returns. */
  act(() => { document.body.focus(); });
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(app.state.location.search).toEqual({}));
  await waitFor(() => expect(listIn(screen.getByRole("main"))).not.toBeNull());
  expect(within(screen.getByTestId("imaging-rail")).queryByTestId("imaging-flow")).toBeNull();
});

it("spec #1224 D5: the copilot sits in the bottom dock (F2 focuses ask) and the clocks are one late pill that opens the late list", async () => {
  /* The reading room with a study in hand: the copilot in the dock, in no column. */
  openAt(`/radiology/read?study=${STUDY}`, REPORTER, READING);
  await screen.findByTestId("station-shell");
  const dock = await screen.findByTestId("imaging-dock");
  expect(dock.closest(".d1-dock-row") ?? dock.querySelector(".d1-dock-row") ?? (dock.classList.contains("d1-dock-row") ? dock : null)).not.toBeNull();
  const copilot = within(dock).getByTestId("radiology-copilot");
  expect(within(copilot).getByTestId("agent-dock")).toBeInTheDocument();
  const ask = within(copilot).getByTestId("agent-ask");
  expect(screen.getAllByTestId("radiology-copilot")).toHaveLength(1);
  expect(copilot.closest("aside")).toBeNull();
  expect(screen.queryByTestId("station-right")).toBeNull();
  fireEvent.keyDown(window, { key: "F2" });
  expect(ask).toHaveFocus();
  unmount();

  /* The desk: one booking 60 minutes late, one checked-in study waiting. One pill, one list, no clocks box. */
  openAt("/radiology/reception", RECEPTIONIST, DESK);
  await screen.findByTestId("station-shell");
  const late = await screen.findByTestId("imaging-late");
  await waitFor(() => expect(late.textContent).toMatch(/\b\d+ late\b/));
  expect(screen.queryByTestId("imaging-late-list")).toBeNull();
  await userEvent.setup().click(late);
  const lateList = await screen.findByTestId("imaging-late-list");
  expect(lateList.textContent).toContain("Sunita Kumari");
  expect(screen.queryByTestId("station-clocks-toggle")).toBeNull();
  expect(screen.queryByTestId("desk-clocks")?.closest(".st-clocks") ?? null).toBeNull();
});

/** A lower-case word joined to another by `_`: a rule, status or gate code. */
const CODE = /\b[a-z]+(?:_[a-z]+)+\b/g;
/** Study types whose names the fixtures give: their codes must not be what a person reads. */
const NAMED_TYPES = ["XR-CHEST", "CT-ABD"];
/** Every text node on its own line: `textContent` glues neighbouring blocks ("impression_requiredA prior …") and hides a code from `\b`. */
function renderedText(root: HTMLElement): string {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: string[] = [];
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) out.push(n.nodeValue ?? "");
  return out.join("\n");
}

it("spec #1224 D6: no internal code appears in the rendered text of any imaging workspace", async () => {
  const screens: [string, string, string[], Record<string, Reply>, string][] = [
    ["front", "/radiology/reception", RECEPTIONIST, DESK, "Ravi Kumar"],
    ["front", "/radiology/reports", RECEPTIONIST, {}, ""],
    ["scan", "/radiology/prep", RADIOGRAPHER, PREP, "Lalita Devi"],
    ["scan", "/radiology/room", RADIOGRAPHER, ROOM, ""],
    ["report", "/radiology/read", REPORTER, READING, "Asha Devi"],
    ["report", `/radiology/read?study=${STUDY}`, REPORTER, READING, "The report needs an impression."],
  ];
  const leaks: string[] = [];
  for (const [ws, path, grants, handlers, waitFor_] of screens) {
    openAt(path, grants, handlers);
    await screen.findByTestId("station-shell");
    if (waitFor_ !== "") await waitFor(() => expect(document.body.textContent).toContain(waitFor_));
    /* The desk's clocks / late list and its no-shows to rebook are part of the screen: open whichever the frame has. */
    const opener = screen.queryByTestId("imaging-late") ?? screen.queryByTestId("station-clocks-toggle");
    if (opener !== null && opener.getAttribute("aria-expanded") !== "true") fireEvent.click(opener);
    await new Promise((r) => setTimeout(r, 50));
    const text = renderedText(document.body);
    for (const m of text.match(CODE) ?? []) leaks.push(`${ws} ${path}: ${m}`);
    for (const code of NAMED_TYPES) if (text.includes(code)) leaks.push(`${ws} ${path}: ${code}`);
    unmount();
  }
  expect([...new Set(leaks)]).toEqual([]);
});

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** `D Mon` of an instant, in IST. */
function istDayMonth(ms: number): RegExp {
  const d = new Date(ms + 330 * 60_000);
  return new RegExp(`\\b0?${d.getUTCDate()}\\s+${MONTHS[d.getUTCMonth()]}\\b`);
}
const ANY_DAY_MONTH = new RegExp(`\\b\\d{1,2}\\s+(?:${MONTHS.join("|")})\\b`);

it("spec #1224 D7: rule text is hidden behind why until opened, and a time that is not today carries its date", async () => {
  const user = userEvent.setup();

  /* The reading room's follow-ups view opens with its rule paragraph. */
  openAt("/radiology/read?view=followups", REPORTER, {
    "GET /api/radiology/reading/followups": { status: 200, body: { rows: [], tiles: { open: 0, overdue: 0, notActed: 0, closedOnTime90: null, recommendedThisMonth: 0 } } },
    "GET /api/copilot/notice": { status: 200, body: { seen: true } },
  });
  await screen.findByTestId("station-shell");
  await screen.findByTestId("followups");
  const RULE = /Every recommendation in a signed report becomes a row/;
  const before = screen.queryByText(RULE);
  if (before !== null) expect(before).not.toBeVisible();
  await user.click(screen.getByRole("button", { name: /why/i }));
  expect(await screen.findByText(RULE)).toBeVisible();
  unmount();

  /* The desk's no-shows to rebook: yesterday's carries its date; today's stays a time. */
  openAt("/radiology/reception", RECEPTIONIST, DESK);
  await screen.findByTestId("station-shell");
  await waitFor(() => expect(calls.map((c) => c.key)).toContain("GET /api/radiology/desk/no-shows"));
  const opener = await waitFor(() => {
    const el = screen.queryByTestId("imaging-late") ?? screen.queryByTestId("station-clocks-toggle");
    expect(el).not.toBeNull();
    return el!;
  });
  if (opener.getAttribute("aria-expanded") !== "true") await user.click(opener);
  const yesterday = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-rebook="N1"]');
    expect(el).not.toBeNull();
    return el!;
  });
  const today = document.querySelector<HTMLElement>('[data-rebook="N2"]')!;
  expect(today).not.toBeNull();
  expect(today.textContent).toMatch(/\b\d{2}:\d{2}\b/);
  expect(today.textContent).not.toMatch(ANY_DAY_MONTH);
  expect(yesterday.textContent).toMatch(/\b\d{2}:\d{2}\b/);
  expect(yesterday.textContent).toMatch(istDayMonth(YESTERDAY_MS));
});
