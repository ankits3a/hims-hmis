import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { AttendancePerson } from "../../src/screens/attendance-person";
import { MyAttendance } from "../../src/screens/my-attendance";
import { HOUSE_GRACE_MINUTES, dayNotes, lateEarly } from "../../src/attendance/rules";
import { meRoute, mount, nowMs, server } from "../../testing/attendance";
import type { Route } from "../../testing/attendance";

jest.mock("expo-secure-store", () => {
  const store = new Map<string, string>([["hmis.session", JSON.stringify({ token: "t1", username: "a.kumar", since: "2026-10-14T03:30:00.000Z" })]]);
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
 * SPEC #1229 — a person's OWN attendance never reads "Partial": a short day reads its minutes late or
 * early, "One punch", or "Short day"; a late Present day reads "Present" and its minutes; the count
 * tile reads "Short days"; and still no clock time while the server says times are off.
 * The clock is the injected `nowMs` (Wed 14 Oct 2026), never the real one.
 */
type Own = { date: string; status: string; reason?: string; lateMinutes?: number | null; earlyMinutes?: number | null; late?: boolean; onePunch?: boolean; lateKnown?: boolean };
const none = { lateMinutes: null, earlyMinutes: null, late: false, onePunch: false };
const DAYS: Own[] = [
  { date: "2026-10-05", status: "present", ...none },
  // An older server: none of the four keys. Reads "Short day", draws no minutes.
  { date: "2026-10-06", status: "partial" },
  { date: "2026-10-07", status: "partial", ...none, lateMinutes: 65, earlyMinutes: 240 },
  { date: "2026-10-08", status: "absent", ...none },
  { date: "2026-10-09", status: "confirm", reason: "one_punch_only", ...none, onePunch: true },
  { date: "2026-10-10", status: "off", ...none },
  { date: "2026-10-11", status: "leave", ...none },
  { date: "2026-10-12", status: "present", ...none, late: true, lateMinutes: 12 },
  { date: "2026-10-13", status: "present", ...none },
  { date: "2026-10-14", status: "partial", ...none, onePunch: true },
];
const PERSON = { pin: "304", name: "Dr A Kumar", dept: "Medicine", post: "Asst Prof" };
const inRange = (url: string): Own[] => {
  const from = /from=(\d{4}-\d{2}-\d{2})/.exec(url)![1]!, to = /to=(\d{4}-\d{2}-\d{2})/.exec(url)![1]!;
  return DAYS.filter((d) => d.date >= from && d.date <= to);
};
const meDays: Route = (_b, url) => ({ status: 200, body: {
  linked: true, configured: true, leadsTeam: false, showsTimes: false, person: PERSON, from: "2026-10-01", to: "2026-10-14",
  today: { date: "2026-10-14", state: "checked_in", status: null }, days: inRange(url), needsConfirm: ["2026-10-09"], marks: [], leaves: [], roster: [], holidays: [],
} });
const selfPerson: Route = (_b, url) => ({ status: 200, body: { detail: "self", showsTimes: false, person: PERSON, from: "2026-10-01", to: "2026-10-14", days: inRange(url), marks: [] } });
const meBody = (url: string): Record<string, unknown> => (meDays as (b: unknown, u: string) => { body: Record<string, unknown> })(undefined, url).body;
const PARTIAL = /Partial|आंशिक/;
const TIME = /\d{1,2}:\d{2}/;

describe("own attendance reads minutes, never Partial (spec #1229)", () => {
  it("spec #1229 D2: Week and Day read a short day's minutes, One punch, or Short day; Partial (or आंशिक) appears nowhere", async () => {
    const s = server([], { "GET /attendance/me": meDays });
    await mount(s.fetcher, <MyAttendance nowMs={nowMs} />);
    expect(await screen.findByTestId("att-day-2026-10-14")).toHaveTextContent(/One punch/);
    expect(screen.getByTestId("my-attendance")).not.toHaveTextContent(PARTIAL);
    await fireEvent.press(screen.getByTestId("att-prev"));
    expect(await screen.findByTestId("att-day-2026-10-07")).toHaveTextContent(/1 hr 5 Min late.*4 hr early/);
    expect(screen.getByTestId("att-day-2026-10-06")).toHaveTextContent(/Short day/);
    expect(screen.getByTestId("att-day-2026-10-06")).not.toHaveTextContent(/Min/);
    expect(screen.getByTestId("my-attendance")).not.toHaveTextContent(PARTIAL);
    await fireEvent.press(screen.getByTestId("att-day-2026-10-07"));
    expect(await screen.findByTestId("att-day")).toHaveTextContent(/1 hr 5 Min late.*4 hr early/);
    expect(screen.getByTestId("my-attendance")).not.toHaveTextContent(PARTIAL);

    const hi = server([], { "GET /attendance/me": meDays });
    await mount(hi.fetcher, <MyAttendance nowMs={nowMs} />, "hi");
    await screen.findByTestId("att-day-2026-10-14");
    expect(screen.getByTestId("my-attendance")).not.toHaveTextContent(PARTIAL);
    await fireEvent.press(screen.getByTestId("att-view-month"));
    await screen.findByTestId("att-month");
    expect(screen.getByTestId("my-attendance")).not.toHaveTextContent(PARTIAL);
  });

  it("spec #1229 D3: a Present day 12 minutes late reads Present and 12 Min late; an on-time Present day reads only Present", async () => {
    const s = server([], { "GET /attendance/me": meDays });
    await mount(s.fetcher, <MyAttendance nowMs={nowMs} />);
    expect(await screen.findByTestId("att-day-2026-10-12")).toHaveTextContent(/^Mon 12Present12 Min late$/);
    expect(screen.getByTestId("att-day-2026-10-13")).toHaveTextContent(/^Tue 13Present$/);
    await fireEvent.press(screen.getByTestId("att-day-2026-10-12"));
    expect(await screen.findByTestId("att-day-word")).toHaveTextContent(/^Present$/);
    expect(screen.getByTestId("att-day")).toHaveTextContent(/12 Min late/);
  });

  it("spec #1229 D4: the Week and Month count tile reads Short days, not Partial; a past one-punch day still reads Confirm with its button", async () => {
    const s = server([], { "GET /attendance/me": meDays });
    await mount(s.fetcher, <MyAttendance nowMs={nowMs} />);
    expect(await screen.findByTestId("att-count-partial")).toHaveTextContent(/^1Short days$/);
    await fireEvent.press(screen.getByTestId("att-view-day"));
    for (let i = 0; i < 5; i += 1) await fireEvent.press(await screen.findByTestId("att-prev"));
    await waitFor(() => expect(screen.getByTestId("att-day-word")).toHaveTextContent(/^⚠ Confirm$/));
    expect(screen.getByTestId("att-day-confirm")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("att-view-week"));
    expect(await screen.findByTestId("att-word-2026-10-09")).toHaveTextContent(/^⚠ Confirm$/);
    await fireEvent.press(screen.getByTestId("att-view-month"));
    await screen.findByTestId("att-month");
    await waitFor(() => expect(screen.getByTestId("att-count-partial")).toHaveTextContent(/^3Short days$/));
  });

  it("spec #1229 D5: no clock time anywhere on My attendance while the server says times are off", async () => {
    const s = server([], { "GET /attendance/me": meDays });
    await mount(s.fetcher, <MyAttendance nowMs={nowMs} />);
    await screen.findByTestId("att-day-2026-10-12");
    expect(screen.getByTestId("my-attendance")).not.toHaveTextContent(TIME);
    await fireEvent.press(screen.getByTestId("att-view-month"));
    await screen.findByTestId("att-month");
    expect(screen.getByTestId("my-attendance")).not.toHaveTextContent(TIME);
    await fireEvent.press(screen.getByTestId("att-view-day"));
    await screen.findByTestId("att-day");
    expect(screen.getByTestId("my-attendance")).not.toHaveTextContent(TIME);
    expect(s.keys()).not.toContain("GET /attendance/me/punches");
  });

  it("spec #1229 D6: a person opening their own page through the person screen sees minutes, One punch or Short day, and a Short days tile; never Partial", async () => {
    const s = server([], { "GET /attendance/person/304": selfPerson });
    await mount(s.fetcher, <AttendancePerson pin="304" name="Dr A Kumar" nowMs={nowMs} />);
    await screen.findByTestId("att-month");
    await waitFor(() => expect(screen.getByTestId("att-count-partial")).toHaveTextContent(/^3Short days$/));
    expect(screen.getByTestId("attendance-person")).not.toHaveTextContent(PARTIAL);
    await fireEvent.press(screen.getByTestId("att-view-week"));
    expect(await screen.findByTestId("att-day-2026-10-14")).toHaveTextContent(/One punch/);
    expect(screen.getByTestId("att-day-2026-10-12")).toHaveTextContent(/Present.*12 Min late/);
    await fireEvent.press(screen.getByTestId("att-prev"));
    expect(await screen.findByTestId("att-day-2026-10-07")).toHaveTextContent(/1 hr 5 Min late.*4 hr early/);
    expect(screen.getByTestId("att-day-2026-10-06")).toHaveTextContent(/Short day/);
    expect(screen.getByTestId("attendance-person")).not.toHaveTextContent(PARTIAL);
    expect(screen.getByTestId("attendance-person")).not.toHaveTextContent(TIME);
  });

  it("spec #1229 D7: with no grace from bioattend the house grace is 10 minutes from the rostered start: 09:11 is 11 Min late, 09:09 is on time; bioattend's 5 wins: 09:06 is 6 Min late", async () => {
    expect(HOUSE_GRACE_MINUTES).toBe(10);
    const slot = { start: "09:00", end: "17:00", off: false, leave: false, holiday: null };
    expect(lateEarly({ firstIn: "09:11", lastOut: "17:00" }, slot, null).lateMinutes).toBe(11);
    expect(lateEarly({ firstIn: "09:09", lastOut: "17:00" }, slot, null).lateMinutes).toBeNull();
    expect(lateEarly({ firstIn: "09:06", lastOut: "17:00" }, slot, 5).lateMinutes).toBe(6);
    expect(lateEarly({ firstIn: "09:01", lastOut: "17:00" }, slot, 0).lateMinutes).toBe(1);
    // Early has no grace.
    expect(lateEarly({ firstIn: "09:00", lastOut: "16:59" }, slot, null).earlyMinutes).toBe(1);
    // The own screen draws the server's numbers as they come.
    const days: Own[] = [
      { date: "2026-10-12", status: "present", ...none, late: true, lateMinutes: 11, lateKnown: true },
      { date: "2026-10-13", status: "present", ...none, late: true, lateKnown: true },
    ];
    const s = server([], { "GET /attendance/me": (_b, url) => ({ status: 200, body: { ...meBody(url), days } }) });
    await mount(s.fetcher, <MyAttendance nowMs={nowMs} />);
    expect(await screen.findByTestId("att-day-2026-10-12")).toHaveTextContent(/^Mon 12Present11 Min late$/);
    expect(screen.getByTestId("att-day-2026-10-13")).toHaveTextContent(/^Tue 13Present$/);
  });

  it("spec #1229 D8: within the grace (lateKnown, no minutes) a day reads only Present with no Late tag, even when the machine said late; the bare Late shows only when the minutes cannot be computed", async () => {
    expect(dayNotes({ word: "present", status: "late", lateMinutes: null, earlyMinutes: null, lateKnown: true })).toEqual([]);
    expect(dayNotes({ word: "present", status: "late", lateMinutes: null, earlyMinutes: null, lateKnown: false })).toEqual([{ kind: "late_flag" }]);
    expect(dayNotes({ word: "present", status: "late", lateMinutes: null, earlyMinutes: null })).toEqual([{ kind: "late_flag" }]);
    const full = (date: string, firstIn: string, lateKnown?: boolean) => ({ date, firstIn, lastOut: "17:00", hoursWorked: 8, status: "late", known: true, shiftName: "OPD day", locked: false, lateMinutes: null, earlyMinutes: null, ...(lateKnown === undefined ? {} : { lateKnown }) });
    const FULL = [full("2026-10-12", "09:08", true), full("2026-10-13", "09:20", false)];
    const mgr = server(["attendance.all.read"], { "GET /attendance/person/501": () => ({ status: 200, body: { detail: "full", person: { pin: "501", name: "Register Late", dept: "Anatomy", post: "Tutor" }, from: "2026-10-12", to: "2026-10-14", today: null, marks: [], leaves: [], roster: [], holidays: [], days: FULL } }) });
    await mount(mgr.fetcher, <AttendancePerson pin="501" name="Register Late" nowMs={nowMs} />);
    await screen.findByTestId("att-month");
    await waitFor(() => expect(screen.getByTestId("att-count-late")).toHaveTextContent(/^1Late$/));
    await fireEvent.press(screen.getByTestId("att-view-week"));
    expect(await screen.findByTestId("att-day-2026-10-12")).toHaveTextContent(/Present/);
    expect(screen.getByTestId("att-day-2026-10-12")).not.toHaveTextContent(/Late/);
    expect(screen.getByTestId("att-day-2026-10-13")).toHaveTextContent(/Late/);

    const own = server([], { "GET /attendance/me": (_b, url) => ({ status: 200, body: { ...meBody(url), days: [{ date: "2026-10-12", status: "present", ...none, late: true, lateKnown: true }] } }) });
    await mount(own.fetcher, <MyAttendance nowMs={nowMs} />);
    expect(await screen.findByTestId("att-day-2026-10-12")).toHaveTextContent(/^Mon 12Present$/);
  });
});
