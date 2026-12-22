import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../lib/api";
import { renderWithRouter } from "../test-utils";
import { HrOvertime } from "./hr-overtime";
import { NewStaffDrawer } from "./hr-staff-new";
import { MyLeave } from "./my-leave";

/** #1236 HR-9 — what the locked D7 does not reach: a decider's entry, a request past its third day, the refusal of the month list. */
const posted: { path: string; body: unknown }[] = [];
let overtimeStatus = 200;
let department: Record<string, string[]> = {};
let earns = false;
let month: unknown = null;

describe("overtime (#1236)", () => {
  beforeEach(() => {
    setToken("tok-1");
    posted.length = 0; overtimeStatus = 200; department = {}; earns = false; month = null;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url, "http://x");
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (init?.method === "POST") { posted.push({ path: url.pathname, body: JSON.parse(String(init.body)) }); return overtimeStatus === 200 ? json({ id: "new", status: "approved" }, 201) : json({ code: "overtime_exists" }, 409); }
      switch (url.pathname) {
        case "/api/auth/me": return json({ actor: { type: "user", id: "me" }, permissions: { hospital: ["attendance.all.read"], scoped: { department, floor: {} } } });
        case "/api/roster/leave/mine": case "/api/roster/leave/to-decide": return json([]);
        case "/api/hr/me/overtime": return json({ linked: true, earns, items: [] });
        case "/api/hr/overtime/to-decide": return json({ items: [{ id: "o9", staffId: "s9", name: "Asha Kumari", department: null, onDate: "2026-01-05", hours: 1, reason: "Late case", requestedAt: "2026-01-05T10:00:00.000Z", approveBy: "2026-01-08", canApprove: false }] });
        case "/api/hr/overtime/people": return json({ items: [{ staffId: "s9", staffCode: "EMP-9", fullName: "Asha Kumari" }] });
        case "/api/hr/overtime": return month !== null ? json(month) : json({ code: "overtime_readers_only" }, 403);
        default: return json({});
      }
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); setToken(null); });

  it("a request past its third day can only be refused, and says so", async () => {
    renderWithRouter(<MyLeave />, "/roster/leave");
    const r = await screen.findByTestId("decide-overtime-o9");
    expect(r).toHaveTextContent("Too late to approve");
    expect(within(r).queryByTestId("decide-overtime-approve")).toBeNull();
    expect(within(r).getByTestId("decide-overtime-refuse")).toBeEnabled();
    // No job that earns it and no department to decide: neither form.
    expect(screen.queryByTestId("overtime-ask")).toBeNull();
    expect(screen.queryByTestId("overtime-enter-open")).toBeNull();
  });

  it("a department's decider enters overtime for a person", async () => {
    department = { "d-1": ["roster.periods.publish"] };
    const user = userEvent.setup();
    renderWithRouter(<MyLeave />, "/roster/leave");
    await user.click(await screen.findByTestId("overtime-enter-open"));
    const form = await screen.findByTestId("overtime-enter");
    await user.selectOptions(await within(form).findByTestId("overtime-person"), "s9");
    await user.selectOptions(within(form).getByTestId("overtime-hours"), "3");
    await user.type(within(form).getByTestId("overtime-reason"), "Two staff absent");
    await user.click(within(form).getByTestId("overtime-enter-save"));
    await waitFor(() => expect(posted).toEqual([{ path: "/api/hr/overtime", body: { staffId: "s9", onDate: expect.any(String), hours: 3, reason: "Two staff absent" } }]));
    expect(await within(form).findByText("Entered and approved.")).toBeTruthy();
  });

  it("the server's refusal of a request is a plain sentence", async () => {
    earns = true; overtimeStatus = 409;
    const user = userEvent.setup();
    renderWithRouter(<MyLeave />, "/roster/leave");
    const form = await screen.findByTestId("overtime-ask");
    await user.type(within(form).getByTestId("overtime-reason"), "Late case");
    await user.click(within(form).getByTestId("overtime-send"));
    expect(await within(form).findByTestId("overtime-error")).toHaveTextContent("There is already a request for this day.");
  });

  it("the month list refused by the server says who can see it, with no download", async () => {
    renderWithRouter(<HrOvertime />, "/hr/overtime");
    expect(await screen.findByTestId("hr-overtime-forbidden")).toHaveTextContent("Only the HR head and HR & payroll");
    expect(screen.queryByTestId("hr-overtime-download")).toBeNull();
  });

  it("comp off taken and lapsed are named and signed, and the totals say each apart", async () => {
    const row = (id: string, status: string, compOffDays: number) => ({
      id, kind: "comp_off", staffId: "s1", staffCode: "EMP-1", fullName: "Asha Kumari", departmentName: null, onDate: "2026-01-05", status,
      hours: null, workedBeyondHours: null, payableHours: null, compOffDays, why: null,
    });
    month = {
      month: "2026-01", departments: [], rows: [row("1", "earned", 1), row("2", "taken", -1), row("3", "lapsed", -0.5), row("4", "lapse_reversed", 0.5), row("5", "adjusted", 0.5)],
      totals: { payableHours: 2, waiting: 1, compOffEarned: 1, compOffTaken: 1, compOffLapsed: 0, compOffAdjusted: 0.5 },
    };
    renderWithRouter(<HrOvertime />, "/hr/overtime");
    const said = ["Comp off earned", "Comp off taken", "Comp off lapsed", "Comp off lapse taken back", "Comp off adjusted by HR"];
    for (const [i, words] of said.entries()) expect(await screen.findByTestId(`hr-overtime-row-${String(i + 1)}`)).toHaveTextContent(words);
    expect(screen.getByTestId("hr-overtime-row-1")).toHaveTextContent("+1");
    expect(screen.getByTestId("hr-overtime-row-3")).toHaveTextContent("-0.5");
    expect(screen.getByTestId("hr-overtime-totals")).toHaveTextContent("Overtime payable 2 h, waiting 1. Comp off: earned 1 d, taken 1 d, lapsed 0 d, adjusted +0.5 d");
  });

  it("a new job shows what its grade gives, and HR's yes or no is sent only when chosen", async () => {
    const user = userEvent.setup();
    renderWithRouter(<NewStaffDrawer departments={[]} onClose={() => undefined} onJoined={async () => undefined} />, "/hr/staff");
    const pick = await screen.findByTestId("hr-new-overtime");
    expect(pick).toHaveTextContent("By grade: no");
    await user.type(screen.getByTestId("hr-new-name"), "New Person");
    await user.type(screen.getByTestId("hr-new-code"), "EMP-10");
    await user.click(screen.getByTestId("hr-new-save"));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]!.body).not.toHaveProperty("earnsOvertime");
    await user.selectOptions(pick, "yes");
    await user.click(screen.getByTestId("hr-new-save"));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]!.body).toMatchObject({ earnsOvertime: true });
  });
});
