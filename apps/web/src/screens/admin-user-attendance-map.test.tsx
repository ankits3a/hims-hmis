import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithProviders } from "../test-utils";
import { AdminUsers } from "./admin-users";
import { shortDay } from "./admin-user-attendance-map";

/**
 * #1161 — the Users drawer's Map panel and the list's ATTENDANCE column. What is asserted is what
 * this screen decides: what it sends (a reason only for a pair that does not match), what it shows
 * of each machine person, and which word the column shows to whom. The server decides every map.
 */
type Reply = { status: number; body: unknown };
type Handler = Reply | (() => Reply);

function mockRoutes(handlers: Record<string, Handler>): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const handler = handlers[`${init?.method ?? "GET"} ${raw.split("?")[0]!}`];
    if (handler === undefined) return new Response("{}", { status: 404 });
    const reply = typeof handler === "function" ? handler() : handler;
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }));
}
function callsTo(method: string, path: string): { body: unknown }[] {
  return vi.mocked(fetch).mock.calls
    .filter(([input, init]) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return (init?.method ?? "GET") === method && raw.split("?")[0] === path;
    })
    .map(([, init]) => ({ body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined }));
}

const ASHA = { id: "u-asha", username: "asha", fullName: "Asha Verma", staffCode: "S-0001", active: true, hasPin: true, mustChangePassword: false, roles: [] };
const RAVI = { id: "u-ravi", username: "ravi.k", fullName: "Ravi Kumar", staffCode: "S-0031", active: true, hasPin: false, mustChangePassword: false, roles: [] };
const ROSTER: Reply = { status: 200, body: { users: [ASHA, RAVI], fullAdministrators: 2 } };
const COUNTS = { active: 30, linked: 1, unlinked: 29, needsAttention: 0, loginsActive: 2, loginsLinked: 1 };
const person = (over: Record<string, unknown>) => ({
  pin: "314", name: "Asha Verma", dept: "Front Office", post: "Receptionist", status: "active", needsAttention: null, login: null,
  joiningDate: "2024-07-01", lastPunch: { device: "OPD", day: "2026-12-07" }, match: null, last4: null, ...over,
});
const panelOf = (people: unknown[], mapped: unknown = null): Reply => ({
  status: 200, body: { login: { userId: "u-asha", username: "asha", fullName: "Asha Verma", linkedPin: mapped === null ? null : "314" }, mapped, people },
});
const identity = (over: Record<string, unknown> = {}, todayShown = false): Reply => ({
  status: 200,
  body: { aadhaarConfigured: true, todayShown, users: [
    { userId: "u-asha", mobile: null, aadhaar: null, attendance: "not_linked", ...over },
    { userId: "u-ravi", mobile: null, aadhaar: null, attendance: "not_linked" },
  ] },
});
const MAP_PATH = "/api/admin/users/attendance-links/for/u-asha";

async function openAsha(): Promise<HTMLElement> {
  await userEvent.click(await screen.findByTestId("admin-open-asha"));
  return screen.findByTestId("admin-user-drawer");
}

describe("Users drawer — map to the attendance machine (#1161)", () => {
  beforeEach(() => { setToken("tok-1"); });
  afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

  it("a person who matches is listed first with what tells them apart, and maps with one click and no reason", async () => {
    mockRoutes({
      "GET /api/admin/users": ROSTER,
      "GET /api/admin/users/identity": identity({ mobile: "9876501234" }),
      [`GET ${MAP_PATH}`]: panelOf([person({ match: "mobile", last4: "1234" })]),
      "POST /api/admin/users/attendance-links": { status: 200, body: { pin: "314", userId: "u-asha", source: "mobile", counts: COUNTS } },
    });
    renderWithProviders(<AdminUsers />);
    const drawer = await openAsha();
    const row = await within(drawer).findByTestId("admin-map-row-314");
    expect(row).toHaveTextContent("Asha Verma");
    expect(row).toHaveTextContent("Pin 314");
    expect(row).toHaveTextContent("Front Office · Receptionist");
    expect(row).toHaveTextContent("Last punch OPD · 7 Dec 2026");
    expect(row).toHaveTextContent("Joined 1 Jul 2024");
    expect(row).toHaveTextContent("Mobile matches ••1234");
    await userEvent.click(within(row).getByTestId("admin-map-go-314"));
    await waitFor(() => expect(callsTo("POST", "/api/admin/users/attendance-links")).toEqual([{ body: { pin: "314", userId: "u-asha" } }]));
    expect(await screen.findByTestId("admin-notice")).toHaveTextContent("asha mapped to Asha Verma (pin 314)");
  });

  it("a person who does not match needs a reason of ten characters or more, and the reason is sent", async () => {
    mockRoutes({
      "GET /api/admin/users": ROSTER,
      "GET /api/admin/users/identity": identity(),
      [`GET ${MAP_PATH}`]: panelOf([person({ pin: "315", name: "A Verma", status: "left", lastPunch: null })]),
      "POST /api/admin/users/attendance-links": { status: 200, body: { pin: "315", userId: "u-asha", source: "hand", counts: COUNTS } },
    });
    renderWithProviders(<AdminUsers />);
    const drawer = await openAsha();
    expect(await within(drawer).findByTestId("admin-map-no-matches")).toBeInTheDocument();
    await userEvent.type(within(drawer).getByTestId("admin-map-search"), "verma");
    const row = await within(drawer).findByTestId("admin-map-row-315");
    expect(row).toHaveTextContent("Left");
    expect(row).toHaveTextContent("No punch yet");
    await userEvent.click(within(row).getByTestId("admin-map-go-315"));
    const confirm = within(row).getByTestId("admin-map-confirm");
    await userEvent.type(within(row).getByTestId("admin-map-reason"), "too short");
    expect(confirm).toBeDisabled();
    await userEvent.type(within(row).getByTestId("admin-map-reason"), " — same person");
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    await waitFor(() => expect(callsTo("POST", "/api/admin/users/attendance-links")).toEqual([{ body: { pin: "315", userId: "u-asha", reason: "too short — same person" } }]));
  });

  it("a refusal is said in words where the eye is", async () => {
    mockRoutes({
      "GET /api/admin/users": ROSTER,
      "GET /api/admin/users/identity": identity({ mobile: "9876501234" }),
      [`GET ${MAP_PATH}`]: panelOf([person({ match: "mobile", last4: "1234" })]),
      "POST /api/admin/users/attendance-links": { status: 409, body: { code: "person_linked" } },
    });
    renderWithProviders(<AdminUsers />);
    const drawer = await openAsha();
    await userEvent.click(await within(drawer).findByTestId("admin-map-go-314"));
    expect(await within(drawer).findByTestId("admin-map-error")).toHaveTextContent("This person is already mapped to another login.");
  });

  it("someone mapped to another login is shown as taken and offers no Map", async () => {
    mockRoutes({
      "GET /api/admin/users": ROSTER,
      "GET /api/admin/users/identity": identity(),
      [`GET ${MAP_PATH}`]: panelOf([person({ login: { userId: "u-ravi", username: "ravi.k", fullName: "Ravi Kumar", source: "hand" } })]),
    });
    renderWithProviders(<AdminUsers />);
    const drawer = await openAsha();
    await userEvent.type(await within(drawer).findByTestId("admin-map-search"), "asha");
    const row = await within(drawer).findByTestId("admin-map-row-314");
    expect(row).toHaveTextContent("Mapped to ravi.k");
    expect(within(row).queryByTestId("admin-map-go-314")).not.toBeInTheDocument();
  });

  it("MAPPED: the person and how they were mapped; Unmap asks a short reason and sends it", async () => {
    mockRoutes({
      "GET /api/admin/users": ROSTER,
      "GET /api/admin/users/identity": identity({ attendance: "linked" }),
      [`GET ${MAP_PATH}`]: panelOf([], person({ login: { userId: "u-asha", username: "asha", fullName: "Asha Verma", source: "hand" } })),
      "POST /api/admin/users/attendance-links/314/unlink": { status: 200, body: { pin: "314", userId: "u-asha", relinksOnSync: false, counts: COUNTS } },
    });
    renderWithProviders(<AdminUsers />);
    const drawer = await openAsha();
    const card = await within(drawer).findByTestId("admin-mapped-card");
    expect(card).toHaveTextContent("Mapped · by hand");
    expect(card).toHaveTextContent("Last punch OPD · 7 Dec 2026");
    expect(card).not.toHaveTextContent("Mapped to asha");
    await userEvent.click(within(drawer).getByTestId("admin-unmap"));
    expect(within(drawer).getByTestId("admin-unmap-confirm")).toBeDisabled();
    await userEvent.type(within(drawer).getByTestId("admin-unmap-reason"), "Wrong person");
    await userEvent.click(within(drawer).getByTestId("admin-unmap-confirm"));
    await waitFor(() => expect(callsTo("POST", "/api/admin/users/attendance-links/314/unlink")).toEqual([{ body: { reason: "Wrong person" } }]));
    expect(await screen.findByTestId("admin-notice")).toHaveTextContent("asha unmapped from pin 314.");
  });

  it("shortDay never moves the date across a time zone", () => {
    expect(shortDay("2026-12-07")).toBe("7 Dec 2026");
    expect(shortDay("2024-01-31")).toBe("31 Jan 2024");
  });
});

describe("Users list — the ATTENDANCE column (#1161)", () => {
  beforeEach(() => { setToken("tok-1"); });
  afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

  it("to a viewer sent today's words: In with the time, Out with the time, Not mapped for the rest", async () => {
    mockRoutes({
      "GET /api/admin/users": ROSTER,
      "GET /api/admin/users/identity": {
        status: 200,
        body: { aadhaarConfigured: true, todayShown: true, users: [
          { userId: "u-asha", mobile: null, aadhaar: null, attendance: "linked", today: { word: "in", firstIn: "09:05", lastOut: null } },
          { userId: "u-ravi", mobile: null, aadhaar: null, attendance: "not_linked" },
        ] },
      },
    });
    renderWithProviders(<AdminUsers />);
    expect(await screen.findByTestId("admin-attendance-asha")).toHaveTextContent("In 09:05");
    expect(screen.getByTestId("admin-attendance-ravi.k")).toHaveTextContent("Not mapped");
    expect(screen.getByText("Attendance", { selector: ".au-colhead span" })).toBeInTheDocument();
  });

  it("to a viewer not sent today's words: the mapping state only", async () => {
    mockRoutes({ "GET /api/admin/users": ROSTER, "GET /api/admin/users/identity": identity({ attendance: "linked" }) });
    renderWithProviders(<AdminUsers />);
    expect(await screen.findByTestId("admin-attendance-asha")).toHaveTextContent("Mapped");
    expect(screen.getByTestId("admin-attendance-asha")).not.toHaveTextContent("In");
  });

  it("Leave, Off and Out read as words", async () => {
    mockRoutes({
      "GET /api/admin/users": ROSTER,
      "GET /api/admin/users/identity": {
        status: 200,
        body: { aadhaarConfigured: true, todayShown: true, users: [
          { userId: "u-asha", mobile: null, aadhaar: null, attendance: "linked", today: { word: "out", firstIn: "08:50", lastOut: "17:02" } },
          { userId: "u-ravi", mobile: null, aadhaar: null, attendance: "linked", today: { word: "leave", firstIn: null, lastOut: null } },
        ] },
      },
    });
    renderWithProviders(<AdminUsers />);
    expect(await screen.findByTestId("admin-attendance-asha")).toHaveTextContent("Out 17:02");
    expect(screen.getByTestId("admin-attendance-ravi.k")).toHaveTextContent("Leave");
  });
});
