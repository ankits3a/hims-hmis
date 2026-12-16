import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../../lib/api";
import { renderWithProviders } from "../../test-utils";
import { MyHr } from "../my-hr";

/**
 * SPEC #1205 D3 — web My HR shows a "Health" card with plain lines from `GET /hr/me/health` (the person's own
 * due dates, dates only), and no card at all when nothing is due. The dates below are a stub reply's; the
 * screen reads no clock for them.
 */
const linked = {
  linked: true, staffId: "s1", asOf: "2026-11-01",
  fullName: "Asha Kumari", staffCode: "EMP-1", designation: "Staff Nurse", departmentName: "General Medicine", grade: "staff_nurse",
  employmentType: "permanent", managerName: null, joiningDate: "2024-01-01", probationEndsOn: null, confirmedOn: "2024-07-02",
  contractEndsOn: null, dateOfBirth: null, mobile: "9800000001", email: null, emergencyName: null, emergencyPhone: null,
  leave: [], credentials: [], training: [], warnings: [],
};
const due = {
  linked: true, asOf: "2026-11-01",
  hepbDoseDueOn: "2027-01-12", titreDueOn: "2026-11-09", exposureFollowUpsDueOn: ["2026-10-28", "2026-11-14"], healthCheckDueOn: "2026-11-05",
};
const nothing = { linked: true, asOf: "2026-11-01", hepbDoseDueOn: null, titreDueOn: null, exposureFollowUpsDueOn: [], healthCheckDueOn: null };

let health: unknown = due;
let healthReads = 0;
function stubApi(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/api/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital: [], scoped: { department: {}, floor: {} } } });
    if (url.pathname === "/api/hr/me") return json(linked);
    if (url.pathname === "/api/hr/me/health") { healthReads += 1; return json(health); }
    if (url.pathname === "/api/hr/me/corrections") return json({ items: [] });
    return json({});
  }));
}

describe("spec #1205 D3 — web My HR Health card", () => {
  beforeEach(() => { health = due; healthReads = 0; setToken("tok-1"); stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setToken(null); });

  it("spec #1205 D3: My HR shows the Health card lines from GET /hr/me/health", async () => {
    renderWithProviders(<MyHr />);
    const card = await screen.findByTestId("my-hr-health");
    expect(card).toHaveTextContent("Health");
    expect(screen.getByTestId("my-hr-health-hepb")).toHaveTextContent("Next hepatitis B dose due 12 Jan");
    expect(screen.getByTestId("my-hr-health-titre")).toHaveTextContent("Hepatitis B titre test due 9 Nov");
    expect(screen.getAllByTestId("my-hr-health-followup").map((e) => e.textContent)).toEqual([
      "Exposure follow-up due 28 Oct", "Exposure follow-up due 14 Nov",
    ]);
    expect(screen.getByTestId("my-hr-health-check")).toHaveTextContent("Health check due 5 Nov");
  });

  it("spec #1205 D3: no card when nothing is due", async () => {
    health = nothing;
    renderWithProviders(<MyHr />);
    await screen.findByTestId("my-hr-job");
    await waitFor(() => expect(healthReads).toBe(1));
    // Give the reply a moment to render, then the card is still absent.
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("my-hr-health")).toBeNull();
  });
});
