import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { I18nProvider } from "../../src/i18n";
import { MyHrScreen } from "../../src/screens/my-hr";
import { SessionProvider, useSession } from "../../src/session";

jest.mock("expo-secure-store", () => {
  const store = new Map<string, string>([["hmis.session", JSON.stringify({ token: "t1", username: "jr", since: "2026-10-07T03:30:00.000Z" })]]);
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
    getItemAsync: jest.fn(async (k: string) => store.get(k) ?? null),
    setItemAsync: jest.fn(async (k: string, val: string) => { store.set(k, val); }),
    deleteItemAsync: jest.fn(async (k: string) => { store.delete(k); }),
  };
});
jest.mock("expo-local-authentication", () => ({ hasHardwareAsync: jest.fn(async () => false), isEnrolledAsync: jest.fn(async () => false), authenticateAsync: jest.fn(async () => ({ success: true })) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }), useLocalSearchParams: () => ({}) }));

/**
 * SPEC #1205 D1 and D4 — the phone's My HR screen: the "Needle-stick or splash? Report it now" card with three
 * buttons (one confirm, one `POST /hr/exposures/report` carrying the kind, then the web's success text), and the
 * "Health" card's lines from `GET /hr/me/health`. The stub answers the contract's shapes; the dates are the stub's,
 * and nothing here reads the clock except the "now" the screen itself sends.
 */
const RECORD = {
  linked: true, staffId: "s1", asOf: "2026-11-01",
  fullName: "Asha Kumari", staffCode: "EMP-1", designation: "Staff Nurse", departmentName: "General Medicine", grade: "staff_nurse",
  employmentType: "permanent", managerName: null, joiningDate: "2024-01-01", probationEndsOn: null, confirmedOn: "2024-07-02",
  contractEndsOn: null, dateOfBirth: null, mobile: "9800000001", email: null, emergencyName: null, emergencyPhone: null,
  leave: [], credentials: [], training: [], warnings: [],
};
const HEALTH = {
  linked: true, asOf: "2026-11-01",
  hepbDoseDueOn: "2027-01-12", titreDueOn: "2026-11-09", exposureFollowUpsDueOn: ["2026-10-28", "2026-11-14"], healthCheckDueOn: "2026-11-05",
};
const NOTHING = { linked: true, asOf: "2026-11-01", hepbDoseDueOn: null, titreDueOn: null, exposureFollowUpsDueOn: [], healthCheckDueOn: null };

let posts: unknown[] = [];
let healthReads = 0;
function server(health: unknown) {
  const f = jest.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url.replace(/^https?:\/\/[^/]+\/api/, "").replace(/\?.*$/, "")}`;
    const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (key === "GET /auth/me") return ok({ actor: { type: "user", id: "jr" }, permissions: { hospital: [], scoped: { department: {}, floor: {} } } });
    if (key === "GET /hr/me") return ok(RECORD);
    if (key === "GET /hr/me/health") { healthReads += 1; return ok(health); }
    if (key === "POST /hr/exposures/report") { posts.push(JSON.parse(String(init?.body))); return ok({ id: "e1", reportedAt: "2026-11-01T05:00:00.000Z" }, 201); }
    return new Response(JSON.stringify({ message: "not_found" }), { status: 404 });
  });
  return f as unknown as typeof fetch;
}
function mount(health: unknown) {
  function Gate() {
    const { state } = useSession();
    if (state.status !== "signedIn") return null;
    return <MyHrScreen />;
  }
  return render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <I18nProvider><SessionProvider fetcher={server(health)}><Gate /></SessionProvider></I18nProvider>
    </SafeAreaProvider>,
  );
}

describe("HR follow-up on the phone (spec #1205)", () => {
  beforeEach(() => { posts = []; healthReads = 0; });

  for (const kind of ["needle_stick", "splash", "other"] as const) {
    it(`spec #1205 D1: My HR shows the three report buttons; confirming ${kind} posts once with that kind and shows the success text`, async () => {
      await mount(NOTHING);
      const card = await screen.findByTestId("my-hr-exposure", {}, { timeout: 5000 });
      expect(card).toHaveTextContent(/Needle-stick or splash\? Report it now/);
      expect(screen.getByTestId("my-hr-exposure-report-needle_stick")).toHaveTextContent(/Needle-stick/);
      expect(screen.getByTestId("my-hr-exposure-report-splash")).toHaveTextContent(/Splash/);
      expect(screen.getByTestId("my-hr-exposure-report-other")).toHaveTextContent(/Other/);

      fireEvent.press(screen.getByTestId(`my-hr-exposure-report-${kind}`));
      // One confirm: nothing is sent until the person says yes.
      expect(await screen.findByText("Report an exposure now? The Emergency duty doctor will be told.")).toBeTruthy();
      expect(posts).toHaveLength(0);
      fireEvent.press(screen.getByTestId("my-hr-exposure-confirm"));

      expect(await screen.findByTestId("my-hr-exposure-done", {}, { timeout: 5000 }))
        .toHaveTextContent("Reported. Go to Emergency now; post-exposure treatment works best within 2 hours.");
      await waitFor(() => expect(posts).toHaveLength(1));
      const body = posts[0] as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(["kind", "occurredAt"]);
      expect(body.kind).toBe(kind);
      expect(Number.isNaN(Date.parse(String(body.occurredAt)))).toBe(false);
    });
  }

  it("spec #1205 D1: cancelling the confirm posts nothing", async () => {
    await mount(NOTHING);
    fireEvent.press(await screen.findByTestId("my-hr-exposure-report-splash", {}, { timeout: 5000 }));
    fireEvent.press(await screen.findByTestId("my-hr-exposure-cancel"));
    await new Promise((r) => setTimeout(r, 50));
    expect(posts).toHaveLength(0);
    expect(screen.getByTestId("my-hr-exposure-report-splash")).toBeTruthy();
  });

  it("spec #1205 D4: phone My HR shows the same Health card lines", async () => {
    await mount(HEALTH);
    const card = await screen.findByTestId("my-hr-card-health", {}, { timeout: 5000 });
    expect(card).toHaveTextContent(/Health/);
    expect(card).toHaveTextContent(/Next hepatitis B dose due 12 Jan/);
    expect(card).toHaveTextContent(/Hepatitis B titre test due 9 Nov/);
    expect(card).toHaveTextContent(/Exposure follow-up due 28 Oct/);
    expect(card).toHaveTextContent(/Exposure follow-up due 14 Nov/);
    expect(card).toHaveTextContent(/Health check due 5 Nov/);
  });

  it("spec #1205 D4: no Health card when nothing is due", async () => {
    await mount(NOTHING);
    await screen.findByTestId("my-hr-card-job", {}, { timeout: 5000 });
    // The screen did ask for the dates; the reply had none.
    await waitFor(() => expect(healthReads).toBe(1));
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByTestId("my-hr-card-health")).toBeNull();
  });
});
