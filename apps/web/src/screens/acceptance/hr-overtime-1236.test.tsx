import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../../lib/api";
import { renderWithRouter } from "../../test-utils";
import { HrOvertime } from "../hr-overtime";
import { MyLeave } from "../my-leave";

/**
 * SPEC #1236 D7 — the web screens: the request form beside My leave, the decider's row in the same
 * "To decide" list as leave, and HR → Overtime, the month list with its CSV.
 *
 * The stub answers the server's shapes (`packages/contracts/src/hr-overtime.ts`).
 */
const posted: { path: string; body: unknown }[] = [];
const seen: string[] = [];
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, kind: "overtime", staffId: `s-${id}`, staffCode: `EMP-${id}`, fullName: `Person ${id}`, departmentName: "General Medicine", onDate: "2026-01-05",
  status: "approved", hours: 2, workedBeyondHours: 2.8, payableHours: 2, compOffDays: null, why: null, ...over,
});
const monthReply = {
  month: "2026-01", departments: [{ id: "d-med", name: "General Medicine" }],
  totals: { payableHours: 2, compOffDays: 1, waiting: 1 },
  rows: [
    row("1"),
    row("2", { payableHours: 0, workedBeyondHours: null, why: "no_pin" }),
    row("3", { kind: "comp_off", status: "earned", hours: null, workedBeyondHours: null, payableHours: null, compOffDays: 1 }),
  ],
};

function stubApi(): void {
  posted.length = 0;
  seen.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    const method = init?.method ?? "GET";
    seen.push(`${method} ${url.pathname}${url.search}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (method === "POST") {
      posted.push({ path: url.pathname, body: init?.body === undefined ? null : JSON.parse(String(init.body)) });
      return json({ id: "new", status: "requested" }, 201);
    }
    switch (url.pathname) {
      case "/api/auth/me": return json({ actor: { type: "user", id: "me" }, permissions: { hospital: ["attendance.all.read", "hr.staff.read"], scoped: { department: {}, floor: {} } } });
      case "/api/roster/leave/mine": case "/api/roster/leave/to-decide": return json([]);
      case "/api/hr/me/leave": return json({ linked: true, staffId: "s1", asOf: "2026-01-06", balances: [{ kind: "comp_off", name: "Comp off", balance: 1, booked: 0, available: 1, usableFrom: null }] });
      case "/api/hr/me/overtime": return json({
        linked: true, earns: true,
        items: [{ id: "o1", onDate: "2026-01-05", hours: 2, reason: "Ward short", status: "requested", declineNote: null, decidedBy: null, canCancel: true }],
      });
      case "/api/hr/overtime/to-decide": return json({
        items: [{ id: "o9", staffId: "s9", name: "Asha Kumari", department: "General Medicine", onDate: "2026-01-05", hours: 1.5, reason: "Two nurses short", approveBy: "2026-01-08", canApprove: true }],
      });
      case "/api/hr/overtime/people": return json({ items: [] });
      case "/api/hr/overtime": return json(monthReply);
      default: return json({});
    }
  }));
}

describe("overtime screens (spec #1236)", () => {
  beforeEach(() => { setToken("tok-1"); stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("spec #1236 D7: beside My leave a person asks for overtime and sees their own; the decider's row approves, and declines only with a reason", async () => {
    const user = userEvent.setup();
    renderWithRouter(<MyLeave />, "/me/leave");
    const form = await screen.findByTestId("overtime-ask");
    await user.selectOptions(within(form).getByTestId("overtime-hours"), "2.5");
    await user.type(within(form).getByTestId("overtime-reason"), "Stayed for a transfer");
    await user.click(within(form).getByTestId("overtime-send"));
    await waitFor(() => expect(posted.find((p) => p.path === "/api/hr/me/overtime")?.body).toEqual({ onDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), hours: 2.5, reason: "Stayed for a transfer" }));
    const mine = await screen.findByTestId("my-overtime-o1");
    await user.click(within(mine).getByTestId("my-overtime-cancel"));
    await waitFor(() => expect(posted.some((p) => p.path === "/api/hr/me/overtime/o1/cancel")).toBe(true));
    expect(await screen.findByTestId("leave-balance-comp_off")).toHaveTextContent("Comp off");

    const list = await screen.findByTestId("leave-to-decide");
    const theirs = within(list).getByTestId("decide-overtime-o9");
    expect(theirs).toHaveTextContent("Asha Kumari");
    expect(theirs).toHaveTextContent("Two nurses short");
    await user.click(within(theirs).getByTestId("decide-overtime-refuse"));
    expect(within(theirs).getByTestId("decide-overtime-refuse-send")).toBeDisabled();
    await user.type(within(theirs).getByTestId("decide-overtime-note"), "Not needed");
    await user.click(within(theirs).getByTestId("decide-overtime-refuse-send"));
    await waitFor(() => expect(posted.find((p) => p.path === "/api/hr/overtime/o9/decide")?.body).toEqual({ approve: false, note: "Not needed" }));
  });

  it("spec #1236 D7: HR → Overtime lists the month with payable hours, comp-off days and the reason for a zero; the filters ask the server", async () => {
    const user = userEvent.setup();
    renderWithRouter(<HrOvertime />, "/hr/overtime");
    expect(await screen.findByTestId("hr-overtime-row-1")).toHaveTextContent("Person 1");
    expect(within(screen.getByTestId("hr-overtime-row-1")).getByTestId("hr-overtime-payable")).toHaveTextContent("2");
    expect(screen.getByTestId("hr-overtime-row-2")).toHaveTextContent("No attendance PIN");
    expect(screen.getByTestId("hr-overtime-row-3")).toHaveTextContent("Comp off");
    expect(screen.getByTestId("hr-overtime-download")).toBeTruthy();
    expect(seen.some((s) => /GET \/api\/hr\/overtime\?month=\d{4}-\d{2}/.test(s))).toBe(true);

    await user.click(screen.getByTestId("hr-overtime-chip-waiting"));
    await waitFor(() => expect(seen.some((s) => s.startsWith("GET /api/hr/overtime?") && s.includes("show=waiting"))).toBe(true));
    await user.type(screen.getByTestId("hr-overtime-search"), "asha");
    await waitFor(() => expect(seen.some((s) => s.startsWith("GET /api/hr/overtime?") && s.includes("q=asha"))).toBe(true));
    expect(screen.getByTestId("hr-overtime").textContent).not.toMatch(/₹|rupee|salary|amount/i);
  });
});
