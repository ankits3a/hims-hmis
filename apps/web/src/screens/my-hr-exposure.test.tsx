import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "../lib/api";
import { renderWithProviders } from "../test-utils";
import { MyHr } from "./my-hr";

/**
 * #1185 HR-7 — My HR's "Report a needle-stick or splash" card: a linked login sees Needle-stick / Splash / Other;
 * one confirm, then one `POST /hr/exposures/report` with the chosen kind, and what to do next. An unlinked login (the server refuses it
 * `not_linked`) sees no button.
 */
const linked = {
  linked: true, staffId: "s1", asOf: "2026-11-01",
  fullName: "Asha Kumari", staffCode: "EMP-1", designation: "Staff Nurse", departmentName: "General Medicine", grade: "staff_nurse",
  employmentType: "permanent", managerName: null, joiningDate: "2024-01-01", probationEndsOn: null, confirmedOn: "2024-07-02",
  contractEndsOn: null, dateOfBirth: null, mobile: "9800000001", email: null, emergencyName: null, emergencyPhone: null,
  leave: [], credentials: [], training: [], warnings: [],
};

let me: unknown = linked;
let reports: { body: unknown }[] = [];
function stubApi(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://x");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/api/auth/me") return json({ actor: { type: "user", id: "u1" }, permissions: { hospital: [], scoped: { department: {}, floor: {} } } });
    if (url.pathname === "/api/hr/me") return json(me);
    if (url.pathname === "/api/hr/me/corrections") return json({ items: [] });
    if (url.pathname === "/api/hr/exposures/report" && init?.method === "POST") {
      reports.push({ body: JSON.parse(String(init.body)) });
      return json({ id: "e1", reportedAt: "2026-11-01T05:00:00.000Z" }, 201);
    }
    return json({});
  }));
}

describe("My HR — report an exposure (#1185)", () => {
  beforeEach(() => { me = linked; reports = []; setToken("tok-1"); stubApi(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setToken(null); });

  for (const [kind, label] of [["needle_stick", "Needle-stick"], ["splash", "Splash"], ["other", "Other"]] as const) {
    it(`"${label}": one confirm, one POST carrying kind ${kind}, then told to go to Emergency`, async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      const user = userEvent.setup();
      renderWithProviders(<MyHr />);
      const card = await screen.findByTestId("my-hr-exposure");
      expect(card).toHaveTextContent("Needle-stick or splash? Report it now");
      const button = screen.getByTestId(`my-hr-exposure-report-${kind}`);
      expect(button).toHaveTextContent(label);
      await user.click(button);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm).toHaveBeenCalledWith("Report an exposure now? The Emergency duty doctor will be told.");
      expect(await screen.findByTestId("my-hr-exposure-done")).toHaveTextContent("Reported. Go to Emergency now; post-exposure treatment works best within 2 hours.");
      await waitFor(() => expect(reports).toHaveLength(1));
      // The time and the chosen kind (for the register only); never anything about the source.
      const body = reports[0]!.body as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(["kind", "occurredAt"]);
      expect(body.kind).toBe(kind);
      expect(Number.isNaN(Date.parse(String(body.occurredAt)))).toBe(false);
    });
  }

  it("cancelling the confirm posts nothing; an unlinked login sees no button", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    renderWithProviders(<MyHr />);
    await user.click(await screen.findByTestId("my-hr-exposure-report-splash"));
    expect(reports).toHaveLength(0);
    cleanup();
    me = { linked: false };
    renderWithProviders(<MyHr />);
    await screen.findByTestId("my-hr-unlinked");
    expect(screen.queryByTestId("my-hr-exposure")).toBeNull();
  });
});
