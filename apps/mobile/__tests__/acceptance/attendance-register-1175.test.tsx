import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { AttendancePerson } from "../../src/screens/attendance-person";
import { MyAttendance } from "../../src/screens/my-attendance";
import { meRoute, mount, nowMs, server } from "../../testing/attendance";

jest.mock("expo-secure-store", () => {
  const store = new Map<string, string>([["hmis.session", JSON.stringify({ token: "t1", username: "hr.one", since: "2026-10-14T03:30:00.000Z" })]]);
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
    getItemAsync: jest.fn(async (k: string) => store.get(k) ?? null),
    setItemAsync: jest.fn(async (k: string, val: string) => { store.set(k, val); }),
    deleteItemAsync: jest.fn(async (k: string) => { store.delete(k); }),
  };
});
jest.mock("expo-local-authentication", () => ({ hasHardwareAsync: jest.fn(async () => false), isEnrolledAsync: jest.fn(async () => false), authenticateAsync: jest.fn(async () => ({ success: true })) }));
jest.mock("expo-haptics", () => ({ notificationAsync: jest.fn(async () => undefined), NotificationFeedbackType: { Success: "success" } }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }), useLocalSearchParams: () => ({}) }));
jest.mock("expo-location", () => ({
  PermissionStatus: { GRANTED: "granted", DENIED: "denied", UNDETERMINED: "undetermined" },
  Accuracy: { High: 4 },
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: "undetermined" })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: { latitude: 25.69, longitude: 85.23 }, mocked: false })),
}));

/**
 * SPEC #1175 D8 — the phone's person screen gets a YEAR view and minutes late on a manager's day rows;
 * a short day shows what happened, not "Partial" (ruling 4); a person's own screen shows neither.
 * The clock is the injected `nowMs` (14 Oct 2026), never the real one.
 */
const ALL = ["attendance.all.read"];
type Day = { date: string; firstIn: string | null; lastOut: string | null; hoursWorked: number | null; status: string; known: boolean; shiftName: string | null; locked: boolean; lateMinutes: number | null; earlyMinutes: number | null };
const d = (date: string, status: string, firstIn: string | null, lastOut: string | null, late: number | null = null, early: number | null = null): Day =>
  ({ date, firstIn, lastOut, hoursWorked: lastOut === null ? 0 : 8, status, known: true, shiftName: "OPD day", locked: false, lateMinutes: late, earlyMinutes: early });
const DAYS: Day[] = [
  d("2026-01-05", "late", "09:12", "17:00", 12), d("2026-01-06", "on_time", "08:55", "17:00"), d("2026-01-07", "absent", null, null),
  d("2026-10-06", "single_punch", "08:59", null), d("2026-10-07", "below_min_half", "10:05", "13:00", 65, 240),
  d("2026-10-12", "late", "09:12", "16:20", 12, 40), d("2026-10-13", "on_time", "08:50", "17:05"),
];
const route = (): Parameters<typeof server>[1][string] => (_b, url) => {
  const from = /from=(\d{4}-\d{2}-\d{2})/.exec(url)![1]!, to = /to=(\d{4}-\d{2}-\d{2})/.exec(url)![1]!;
  return { status: 200, body: { detail: "full", person: { pin: "501", name: "Register Late", dept: "Anatomy", post: "Tutor" }, from, to, marks: [], leaves: [], roster: [], holidays: [], days: DAYS.filter((x) => x.date >= from && x.date <= to) } };
};

describe("phone: a year and the minutes late for a manager (spec #1175)", () => {
  it("spec #1175 D8: Year shows twelve monthly totals from the person's year; a manager's day row reads '12 Min late'; a short day reads its minutes or One punch, not Partial; the own screen shows no time and no late", async () => {
    const s = server(ALL, { "GET /attendance/person/501": route() });
    await mount(s.fetcher, <AttendancePerson pin="501" name="Register Late" nowMs={nowMs} />);
    await screen.findByTestId("att-month");
    await fireEvent.press(screen.getByTestId("att-view-year"));
    await waitFor(() => expect(s.sent("GET /attendance/person/501").map((c) => c.url)).toContain("/attendance/person/501?from=2026-01-01&to=2026-10-14"));
    expect(await screen.findByTestId("att-year-2026-01")).toHaveTextContent(/Jan.*2 \/ 3.*Present.*1.*Late/);
    for (let m = 1; m <= 12; m += 1) expect(screen.getByTestId(`att-year-2026-${String(m).padStart(2, "0")}`)).toBeTruthy();
    expect(screen.getByTestId("attendance-person")).not.toHaveTextContent(/Partial/);
    await fireEvent.press(screen.getByTestId("att-year-2026-10"));
    expect(await screen.findByTestId("att-month")).toBeTruthy();

    // The month opened on the 1st, so Week starts at 28 Sep – 4 Oct; two steps forward reach the 12th.
    await fireEvent.press(screen.getByTestId("att-view-week"));
    await fireEvent.press(await screen.findByTestId("att-next"));
    expect(await screen.findByTestId("att-day-2026-10-06")).toHaveTextContent(/One punch/);
    expect(screen.getByTestId("att-day-2026-10-07")).toHaveTextContent(/1 hr 5 Min late.*4 hr early/);
    await fireEvent.press(screen.getByTestId("att-next"));
    expect(await screen.findByTestId("att-day-2026-10-12")).toHaveTextContent(/09:12–16:20.*12 Min late.*40 Min early/);
    expect(screen.getByTestId("attendance-person")).not.toHaveTextContent(/Partial/);

    const own = server([], { "GET /attendance/me": meRoute() });
    await mount(own.fetcher, <MyAttendance nowMs={nowMs} />);
    await screen.findByTestId("my-attendance");
    expect(screen.getByTestId("my-attendance")).not.toHaveTextContent(/Min late|Min early|\d{1,2}:\d{2}/);
  });
});
