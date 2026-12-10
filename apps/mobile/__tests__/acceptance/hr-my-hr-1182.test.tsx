import { render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { I18nProvider } from "../../src/i18n";
import { MyHrHomeCard, MyHrScreen } from "../../src/screens/my-hr";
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
 * SPEC #1182 D4 — the phone's My HR screen renders its four cards (Job, Leave, Credentials, Training) from
 * the server's `GET /hr/me`, and the home card shows only when the reply carries a warning. The stub
 * answers the contract's shape (`packages/contracts/src/hr-me.ts`); nothing here reads the clock.
 */
const RECORD = {
  linked: true, staffId: "s1", asOf: "2026-10-20",
  fullName: "Asha Kumari", staffCode: "EMP-1", designation: "Staff Nurse", departmentName: "General Medicine", grade: "staff_nurse",
  employmentType: "permanent", managerName: "Ward Sister Rao", joiningDate: "2024-01-01", probationEndsOn: "2024-07-01", confirmedOn: "2024-07-02",
  contractEndsOn: null, dateOfBirth: "1990-04-02", mobile: "9800000001", email: null, emergencyName: null, emergencyPhone: null,
  leave: [{ kind: "EL", name: "Earned leave", balance: 4.5, booked: 0, available: 4.5, usableFrom: null }],
  credentials: [{ credentialKey: "bls", name: "BLS", validFrom: "2024-11-09", validTo: "2026-11-09", status: "expiring", daysLeft: 20 }],
  training: [{ courseKey: "induction", name: "Induction", status: "overdue", dueOn: "2024-01-08", validUntil: null }],
  warnings: ["BLS expires in 20 days", "Induction overdue"],
};
const QUIET = { ...RECORD, credentials: [], training: [{ courseKey: "induction", name: "Induction", status: "done", dueOn: null, validUntil: null }], warnings: [] };

function server(reply: unknown) {
  const f = jest.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url.replace(/^https?:\/\/[^/]+\/api/, "").replace(/\?.*$/, "")}`;
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (key === "GET /auth/me") return ok({ actor: { type: "user", id: "jr" }, permissions: { hospital: [], scoped: { department: {}, floor: {} } } });
    if (key === "GET /hr/me") return ok(reply);
    if (key === "GET /hr/me/corrections") return ok({ items: [] });
    return new Response(JSON.stringify({ message: "not_found" }), { status: 404 });
  });
  return f as unknown as typeof fetch;
}
function mount(reply: unknown, what: "screen" | "home") {
  function Gate() {
    const { state } = useSession();
    if (state.status !== "signedIn") return null;
    return what === "screen" ? <MyHrScreen /> : <MyHrHomeCard />;
  }
  return render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <I18nProvider><SessionProvider fetcher={server(reply)}><Gate /></SessionProvider></I18nProvider>
    </SafeAreaProvider>,
  );
}

describe("HR-4 My HR on the phone (spec #1182)", () => {
  it("spec #1182 D4: My HR renders the four cards from the record", async () => {
    await mount(RECORD, "screen");
    expect(await screen.findByTestId("my-hr-card-job", {}, { timeout: 5000 })).toHaveTextContent(/Staff Nurse/);
    expect(screen.getByTestId("my-hr-card-leave")).toHaveTextContent(/EL 4\.5/);
    expect(screen.getByTestId("my-hr-card-credentials")).toHaveTextContent(/BLS expires in 20 days/);
    expect(screen.getByTestId("my-hr-card-training")).toHaveTextContent(/Induction overdue/);
  });

  it("spec #1182 D4: the home card shows when there is a warning", async () => {
    await mount(RECORD, "home");
    expect(await screen.findByTestId("home-my-hr", {}, { timeout: 5000 })).toHaveTextContent(/BLS expires in 20 days/);
  });

  it("spec #1182 D4: the home card shows nothing when there is no warning, or no staff record", async () => {
    for (const reply of [QUIET, { linked: false }]) {
      const view = await mount(reply, "home");
      // Let the read settle, then look: nothing is drawn.
      await new Promise((r) => setTimeout(r, 300));
      expect(screen.queryByTestId("home-my-hr")).toBeNull();
      view.unmount();
    }
  });
});
