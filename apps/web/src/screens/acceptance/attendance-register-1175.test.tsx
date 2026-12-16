import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../../lib/auth";
import { setToken } from "../../lib/api";
import { router } from "../../router";
import { renderWithProviders, stubFetch } from "../../test-utils";
import { AttendanceRegister } from "../attendance-register";

/**
 * SPEC #1175 — the web's attendance register for HR & payroll: Day, Week, Month and Year, a person
 * opened from a row, a download, and (ruling 4) no "Partial" anywhere a manager looks.
 */
type Day = { date: string; word: string; status: string; firstIn: string | null; lastOut: string | null; hours: number | null; lateMinutes: number | null; earlyMinutes: number | null; onePunch: boolean };
const totals = { present: 1, absent: 0, leave: 0, off: 0, short: 0, unknown: 0, lateDays: 1, lateMinutes: 12, earlyMinutes: 40, hours: 7.1 };
function person(pin: string, name: string, days: Day[]) {
  return { pin, name, dept: "Anatomy", post: "Tutor", hasLogin: true, days, totals };
}
function dayAt(date: string, d: Partial<Day>): Day {
  return { date, word: "present", status: "on_time", firstIn: "09:00", lastOut: "17:00", hours: 8, lateMinutes: null, earlyMinutes: null, onePunch: false, ...d };
}
function registerReply(url: URL) {
  const from = url.searchParams.get("from")!;
  return {
    from, to: url.searchParams.get("to")!, depts: ["Anatomy"],
    people: [
      person("501", "Register Late", [dayAt(from, { status: "late", firstIn: "09:12", lastOut: "16:20", hours: 7.1, lateMinutes: 12, earlyMinutes: 40 })]),
      person("507", "Register OnePunch", [dayAt(from, { word: "partial", status: "single_punch", lastOut: null, hours: 0, onePunch: true })]),
      person("508", "Register Short", [dayAt(from, { word: "partial", status: "below_min_half", firstIn: "10:05", lastOut: "13:00", hours: 2.9, lateMinutes: 65, earlyMinutes: 240 })]),
    ],
  };
}
const month = (m: string) => ({ month: m, present: 20, absent: 1, leave: 1, off: 4, short: 2, unknown: 0, lateDays: 3, lateMinutes: 41, earlyMinutes: 0, hours: 160 });

const seen: string[] = [];
function stubApi(): void {
  seen.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    seen.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/api/attendance/register") return json(registerReply(url));
    if (url.pathname === "/api/attendance/year") {
      const y = url.searchParams.get("year")!;
      return json({ year: Number(y), people: [{ pin: "501", name: "Register Late", dept: "Anatomy", post: "Tutor", hasLogin: true, months: Array.from({ length: 12 }, (_, i) => month(`${y}-${String(i + 1).padStart(2, "0")}`)), totals: month(y) }] });
    }
    if (url.pathname === "/api/attendance/person/501") {
      const from = url.searchParams.get("from")!;
      return json({ detail: "full", person: { pin: "501", name: "Register Late", dept: "Anatomy", post: "Tutor" }, from, to: url.searchParams.get("to"), today: null, marks: [], leaves: [], roster: [], holidays: [],
        days: [dayAt(from, { status: "late", firstIn: "09:12", lastOut: "16:20", hours: 7.1, lateMinutes: 12, earlyMinutes: 40 })] });
    }
    if (url.pathname.endsWith("/csv")) return new Response("﻿Pin\r\n", { status: 200, headers: { "Content-Type": "text/csv", "Content-Disposition": "attachment; filename=\"attendance.csv\"" } });
    return new Response("{}", { status: 404 });
  }));
}

function renderShell(hospital: string[]): void {
  stubFetch({
    "GET /api/auth/me": { actor: { type: "user", id: "u1" }, permissions: { hospital, scoped: { department: {}, floor: {} } } },
    "GET /api/ops/mode": { mode: "commissioning" },
    "GET /api/alerts": { items: [] },
    "GET /api/patients/search": { items: [] },
    "GET /api/opd/summary": { departments: [] },
    "GET /api/billing/session/current": { session: null },
    "GET /api/me/figures": { registered: 0, visits: 0, collected: 0, waiting: 0 },
  });
  setToken("t-1");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <RouterProvider router={router} history={createMemoryHistory({ initialEntries: ["/merge"] })} />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

describe("attendance register (spec #1175)", () => {
  beforeEach(() => {
    setToken("tok-1");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("spec #1175 D7: the nav offers Attendance only with attendance.all.read; Day, Week, Month and Year draw from the server with in/out, hours and late; a row opens the person; Download asks for the CSV of the period on screen", async () => {
    renderShell(["attendance.all.read"]);
    await waitFor(() => expect(document.querySelector('a[href="/attendance"]')).not.toBeNull());
    cleanup();
    renderShell(["patients.read"]);
    await waitFor(() => expect(document.querySelector('a[href="/admin/users"], a[href="/merge"], nav')).not.toBeNull());
    expect(document.querySelector('a[href="/attendance"]')).toBeNull();
    cleanup();

    stubApi();
    const user = userEvent.setup();
    renderWithProviders(<AttendanceRegister />);
    const late = await screen.findByTestId("att-reg-row-501");
    expect(within(late).getByText("09:12")).toBeTruthy();
    expect(within(late).getByText("16:20")).toBeTruthy();
    expect(within(late).getByText(/12 Min late/)).toBeTruthy();
    expect(seen.some((s) => s.startsWith("GET /api/attendance/register?"))).toBe(true);

    await user.click(screen.getByTestId("att-reg-tab-month"));
    await waitFor(() => expect(seen.some((s) => /GET \/api\/attendance\/register\?from=\d{4}-\d{2}-01&to=/.test(s))).toBe(true));
    await user.click(screen.getByTestId("att-reg-download"));
    await waitFor(() => expect(seen.some((s) => /GET \/api\/attendance\/register\/csv\?from=\d{4}-\d{2}-01&to=/.test(s))).toBe(true));

    await user.click(screen.getByTestId("att-reg-tab-week"));
    await waitFor(() => expect(screen.getByTestId("att-reg-row-501")).toBeTruthy());

    await user.click(screen.getByTestId("att-reg-tab-year"));
    await waitFor(() => expect(seen.some((s) => /GET \/api\/attendance\/year\?year=\d{4}/.test(s))).toBe(true));
    await screen.findByTestId("att-reg-year-501");
    await user.click(screen.getByTestId("att-reg-download"));
    await waitFor(() => expect(seen.some((s) => /GET \/api\/attendance\/year\/csv\?year=\d{4}/.test(s))).toBe(true));

    await user.click(screen.getByTestId("att-reg-tab-day"));
    await user.click(await screen.findByTestId("att-reg-open-501"));
    const panel = await screen.findByTestId("att-person-panel");
    await waitFor(() => expect(seen.some((s) => s.startsWith("GET /api/attendance/person/501?"))).toBe(true));
    await waitFor(() => expect(within(panel).getByText("09:12")).toBeTruthy());
    expect(within(panel).getByText(/12 Min late/)).toBeTruthy();
  });

  it("spec #1175 D9: a short day reads the minutes or One punch, never Partial; the year table has no Partial column", async () => {
    stubApi();
    const user = userEvent.setup();
    renderWithProviders(<AttendanceRegister />);
    const short = await screen.findByTestId("att-reg-row-508");
    expect(within(short).getByText(/1 hr 5 Min late/)).toBeTruthy();
    expect(within(short).getByText(/4 hr early/)).toBeTruthy();
    expect(within(await screen.findByTestId("att-reg-row-507")).getByText(/One punch/)).toBeTruthy();
    expect(screen.queryByText(/Partial/i)).toBeNull();
    await user.click(screen.getByTestId("att-reg-tab-month"));
    await screen.findByTestId("att-reg-row-508");
    expect(screen.queryByText(/Partial/i)).toBeNull();
    await user.click(screen.getByTestId("att-reg-tab-year"));
    await screen.findByTestId("att-reg-year-501");
    expect(screen.queryByText(/Partial/i)).toBeNull();
    await act(async () => {});
  });
});
