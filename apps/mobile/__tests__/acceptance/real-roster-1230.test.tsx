import { screen, within } from "@testing-library/react-native";
import { AttendanceManage } from "../../src/screens/attendance-manage";
import { MyAttendance } from "../../src/screens/my-attendance";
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
 * SPEC #1230 — the phone half: "My shifts" on My attendance (D6), and the manager today lists tagging and
 * counting late by the server's judgement, not the machine's raw status (D7). The clock is the injected
 * `nowMs` (Wed 14 Oct 2026), never the real one.
 */
const slot = (date: string, over: Record<string, unknown> = {}) => ({ date, shiftName: null, start: null, end: null, off: false, leave: false, holiday: null, ...over });
const SHIFTS = {
  linked: true, from: "2026-10-14", to: "2026-10-21",
  days: [
    slot("2026-10-14", { shiftName: "General", start: "09:00", end: "17:00" }),
    slot("2026-10-15", { off: true }),
    slot("2026-10-16", { shiftName: "General", leave: true }),
    slot("2026-10-17", { holiday: "Diwali" }),
    slot("2026-10-18"),
    slot("2026-10-19", { shiftName: "Night", start: "20:00", end: "08:00" }),
    slot("2026-10-20", { shiftName: "General", start: "09:00", end: "17:00" }),
    slot("2026-10-21", { shiftName: "General", start: "09:00", end: "17:00" }),
  ],
};
const shiftsRoute: Route = { status: 200, body: SHIFTS };
const TIME = /\d{1,2}:\d{2}/;

describe("the real roster on the phone (spec #1230)", () => {
  it("spec #1230 D6: My attendance shows My shifts for today and the next 7 days, each with its day, shift name and start–end, or Off / Leave / Holiday; no punch time appears", async () => {
    const s = server([], { "GET /attendance/me": meRoute(), "GET /attendance/me/shifts": shiftsRoute });
    await mount(s.fetcher, <MyAttendance nowMs={nowMs} />);
    const block = await screen.findByTestId("att-shifts");
    expect(block).toHaveTextContent(/My shifts/);
    expect(screen.getByTestId("att-shift-2026-10-14")).toHaveTextContent(/^Wed 14 · General · 09:00–17:00$/);
    expect(screen.getByTestId("att-shift-2026-10-15")).toHaveTextContent(/^Thu 15 · Off$/);
    expect(screen.getByTestId("att-shift-2026-10-16")).toHaveTextContent(/^Fri 16 · Leave$/);
    expect(screen.getByTestId("att-shift-2026-10-17")).toHaveTextContent(/^Sat 17 · Holiday · Diwali$/);
    expect(screen.getByTestId("att-shift-2026-10-18")).toHaveTextContent(/^Sun 18 · —$/);
    expect(screen.getByTestId("att-shift-2026-10-19")).toHaveTextContent(/^Mon 19 · Night · 20:00–08:00$/);
    expect(within(block).getAllByTestId(/^att-shift-\d/)).toHaveLength(8);
    // Every clock time on the screen is a schedule time inside My shifts: none is a punch.
    expect(screen.queryAllByText(TIME).length).toBe(within(block).queryAllByText(TIME).length);
    expect(s.keys()).not.toContain("GET /attendance/me/punches");

    // An older server with no /attendance/me/shifts: no block, the rest as before.
    const old = server([], { "GET /attendance/me": meRoute() });
    await mount(old.fetcher, <MyAttendance nowMs={nowMs} />);
    await screen.findByTestId("att-day-2026-10-14");
    expect(screen.queryByTestId("att-shifts")).toBeNull();

    const hi = server([], { "GET /attendance/me": meRoute(), "GET /attendance/me/shifts": shiftsRoute });
    await mount(hi.fetcher, <MyAttendance nowMs={nowMs} />, "hi");
    const hiBlock = await screen.findByTestId("att-shifts");
    expect(hiBlock).not.toHaveTextContent(/My shifts|Off|Leave|Holiday/);
    expect(screen.getByTestId("att-shift-2026-10-14")).toHaveTextContent(/General · 09:00–17:00$/);
  });

  const row = (pin: string, status: string | null, firstIn: string | null, over: Record<string, unknown> = {}) =>
    ({ pin, name: `Person ${pin}`, dept: "Nursing", post: "Staff", status, known: true, firstIn, lastOut: null, onDuty: firstIn !== null, hasLogin: true, ...over });

  it("spec #1230 D7: the phone's today lists tag a person Late and count them by the server's late, not the machine's status; an older server's row keeps the machine's late", async () => {
    const people = [
      row("701", "late", "09:09", { late: false, lateMinutes: null }),
      row("703", "on_time", "09:25", { late: true, lateMinutes: 25 }),
      row("704", "late", "09:40", { late: false, lateMinutes: null }),
      row("705", "late", "09:40"),
    ];
    const s = server(["attendance.all.read"], { "GET /attendance/today": { status: 200, body: { date: "2026-10-14", configured: true, people, summary: { total: 4, byStatus: {}, byDept: [] } } } });
    await mount(s.fetcher, <AttendanceManage />);
    await screen.findByTestId("att-today-list");
    expect(screen.getByTestId("att-person-701")).not.toHaveTextContent(/Late/);
    expect(screen.getByTestId("att-person-703")).toHaveTextContent(/Late/);
    expect(screen.getByTestId("att-person-704")).not.toHaveTextContent(/Late/);
    expect(screen.getByTestId("att-person-705")).toHaveTextContent(/Late/);
    expect(screen.getByTestId("att-count-late")).toHaveTextContent(/^2Late$/);

    const member = (userId: string, pin: string, today: Record<string, unknown>) => ({ userId, name: `Member ${pin}`, linked: true, pin, today: { known: true, lastOut: null, onDuty: true, ...today }, appMark: null });
    const team = server([], { "GET /attendance/team/today": { status: 200, body: { date: "2026-10-14", summary: { total: 2, linked: 2 }, members: [
      member("u-701", "701", { status: "late", firstIn: "09:09", late: false, lateMinutes: null }),
      member("u-703", "703", { status: "on_time", firstIn: "09:25", late: true, lateMinutes: 25 }),
    ] } } });
    await mount(team.fetcher, <AttendanceManage lead />);
    await screen.findByTestId("att-team-list");
    expect(screen.getByTestId("att-member-u-701")).not.toHaveTextContent(/Late/);
    expect(screen.getByTestId("att-member-u-703")).toHaveTextContent(/Late/);
    expect(screen.getByTestId("att-count-late")).toHaveTextContent(/^1Late$/);
  });
});
