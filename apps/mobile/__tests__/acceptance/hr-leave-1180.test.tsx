import { fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { I18nProvider } from "../../src/i18n";
import { MyLeaveScreen } from "../../src/screens/my-leave";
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
 * SPEC #1180 D7 (phone half) — My leave shows the person's balances in short text, and the request
 * form warns "N days beyond balance: unpaid" from the server's preview. The clock is the injected
 * `nowMs` (20 Oct 2026), never the real one.
 */
const NOW = Date.parse("2026-10-20T04:00:00.000Z");
const BALANCES = [
  { kind: "EL", name: "Earned leave", balance: 4.5, booked: 0, available: 4.5, usableFrom: null },
  { kind: "CL", name: "Casual leave", balance: 1, booked: 0, available: 1, usableFrom: null },
];
const previews: unknown[] = [];
function server() {
  const f = jest.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url.replace(/^https?:\/\/[^/]+\/api/, "")}`;
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (key === "GET /auth/me") return ok({ actor: { type: "user", id: "jr" }, permissions: { hospital: [], scoped: { department: {}, floor: {} } } });
    if (key === "GET /roster/leave/mine" || key === "GET /roster/leave/to-decide") return ok([]);
    if (key === "GET /hr/me/leave") return ok({ linked: true, staffId: "s1", asOf: "2026-10-20", balances: BALANCES });
    if (key === "POST /hr/me/leave/preview") {
      previews.push(JSON.parse(String(init?.body)));
      return ok({ days: 3, balance: 1, beyondBalanceDays: 2 });
    }
    return new Response(JSON.stringify({ message: "not_found" }), { status: 404 });
  });
  return f as unknown as typeof fetch;
}
function Gate() { const { state } = useSession(); return state.status !== "signedIn" ? null : <MyLeaveScreen nowMs={() => NOW} />; }
const mount = async () => await render(
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
    <I18nProvider><SessionProvider fetcher={server()}><Gate /></SessionProvider></I18nProvider>
  </SafeAreaProvider>,
);

describe("HR-2 leave balances on the phone (spec #1180)", () => {
  beforeEach(() => { previews.length = 0; });

  it("spec #1180 D7: My leave shows the balances and the beyond-balance warning", async () => {
    await mount();
    expect(await screen.findByTestId("my-leave-balance-EL", {}, { timeout: 5000 })).toHaveTextContent("EL 4.5");
    // React Native's toHaveTextContent matches the WHOLE text: the short line reads "EL 4.5 · CL 1".
    expect(screen.getByTestId("my-leave-balance-CL")).toHaveTextContent("· CL 1");

    await fireEvent.press(screen.getByTestId("leave-kind-CL"));
    await fireEvent.changeText(screen.getByTestId("leave-from"), "12/11");
    await fireEvent.press(screen.getByTestId("leave-days-3"));
    expect(await screen.findByTestId("leave-beyond-balance", {}, { timeout: 5000 })).toHaveTextContent("2 days beyond balance: unpaid");
    expect(previews).toContainEqual({ kind: "CL", from: "2026-11-12", to: "2026-11-14" });
  });
});
