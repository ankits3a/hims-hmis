import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../../lib/api";
import { renderWithProviders } from "../../test-utils";
import { RadiologyHod } from "../radiology-hod";
import { RadiologyRoom } from "../radiology-room";
import { ImagingResultsInbox } from "../../components/radiology/imaging-results-inbox";

/**
 * ACCEPTANCE — issue #1108, spec docs/specs/1108-imaging-switches.md (owner APPROVED 2026-12-16), the web
 * halves of D1, D3 and D4: the HOD sees seven switches, the scan-room console offers "Hide for me" beside
 * the suggested protocol (and shows nothing when the department turned it off), and the doctor can hide the
 * follow-up reminder where the follow-ups are booked. The core file covers every id; these are the screens.
 */
type Reply = { status: number; body: unknown };
let seen: { key: string; body: unknown }[] = [];
function mockRoutes(handlers: Record<string, Reply>): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const key = `${init?.method ?? "GET"} ${raw.split("?")[0]!}`;
    seen.push({ key, body: typeof init?.body === "string" ? JSON.parse(init.body) as unknown : null });
    const reply = handlers[key];
    if (reply === undefined) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }));
}
beforeEach(() => { setToken("t"); seen = []; });
afterEach(() => { vi.unstubAllGlobals(); });
const bodiesOf = (key: string): unknown[] => seen.filter((s) => s.key === key).map((s) => s.body);

/* ─────────────────────────────── D1 ─────────────────────────────── */

it("spec #1108 D1 (web): the HOD's switch list shows the seven automations, the three aids named", async () => {
  const auto = (kind: string, enabled: boolean) => ({
    kind, enabled, isDefault: true, reason: null, changedBy: null, changedByName: null, changedAt: null, lastRun: null,
  });
  mockRoutes({
    "GET /api/radiology/supervisor/automations": { status: 200, body: { automations: [
      auto("no_show_sweep", true), auto("patient_reminders", false), auto("hod_digest", true), auto("register_completeness", true),
      auto("readiness_forecast", true), auto("protocol_suggestion", true), auto("followup_prompt", true),
    ] } },
    "POST /api/radiology/supervisor/automations/readiness_forecast": { status: 201, body: { kind: "readiness_forecast", enabled: false, changed: true } },
  });
  renderWithProviders(<RadiologyHod view="quality" />);
  const autos = await screen.findByTestId("hod-automations");
  await waitFor(() => { expect(autos.querySelectorAll("[data-automation]")).toHaveLength(7); });
  const row = (kind: string) => autos.querySelector(`[data-automation="${kind}"]`) as HTMLElement;
  expect(row("readiness_forecast")).toHaveTextContent("Readiness forecast at booking");
  expect(row("protocol_suggestion")).toHaveTextContent("Protocol suggestion at the console");
  expect(row("followup_prompt")).toHaveTextContent("Follow-up reminder for doctors");

  const off = within(row("readiness_forecast")).getByTestId("switch-readiness_forecast");
  expect(off).toBeDisabled();
  await userEvent.type(within(row("readiness_forecast")).getByRole("textbox"), "bells while the lab is down");
  await userEvent.click(off);
  await waitFor(() => {
    expect(bodiesOf("POST /api/radiology/supervisor/automations/readiness_forecast")).toEqual([{ enabled: false, reason: "bells while the lab is down" }]);
  });
});

/* ─────────────────────────────── D3 ─────────────────────────────── */

const TECH = ["radiology.acquire", "radiology.worklist.read", "radiology.gates.satisfy", "radiology.checkin"];
const DEVICE = { id: "D-CT", code: "CT-1", name: "CT scanner", modality: "ct", room: "Room 104", portable: false, status: "available", ionising: false, licensedNow: true };
const PLAIN = { study_type_code: "CT-HEAD", name: "CT brain, plain", technique: "Axial, skull base to vertex." };
const TRAUMA = { study_type_code: "CT-HEAD", name: "CT brain, trauma", technique: "Bone and brain windows.", indication_cues: ["head injury"] };
const roomView = (protocol: Record<string, unknown>) => ({
  studyId: "S1", accessionNo: "R2611150001", status: "in_acquisition", priority: "routine", studyTypeCode: "CT-HEAD",
  studyTypeName: "CT head", modality: "ct", bodyPart: "head", contrastOption: "none", lateralityApplicable: false,
  laterality: "na", ionising: false, bedsideLocation: null, encounterNo: "V1", patientId: "P1", mintedStudyInstanceUid: "2.25.1234",
  patient: { name: "Asha Devi", uhid: "HMS-00000001-5", restricted: false, ageYears: 30, sex: "male", allergies: [], weight: null },
  device: DEVICE, drl: [], renal: null, repeats: [],
  protocol: { book: "active", version: 3, choices: [PLAIN, TRAUMA], ...protocol },
});
const roomRoutes = (protocol: Record<string, unknown>): Record<string, Reply> => ({
  "GET /api/auth/me": { status: 200, body: { actor: { type: "user", id: "u-1" }, permissions: { hospital: TECH, scoped: { department: {}, floor: {} } } } },
  "GET /api/radiology/devices": { status: 200, body: { devices: [DEVICE] } },
  "GET /api/radiology/worklist": { status: 200, body: { rows: [] } },
  "GET /api/radiology/studies/S1/room": { status: 200, body: { study: roomView(protocol) } },
  "GET /api/radiology/studies/S1/readiness": { status: 200, body: { state: "in_acquisition", ready: true, open: [], gates: [] } },
  "PUT /api/radiology/me/aids/protocol_suggestion": { status: 200, body: { aid: "protocol_suggestion", hidden: true, changed: true } },
});

it("spec #1108 D3 (web): beside the suggested protocol a \"Hide for me\" control sends the personal hide", async () => {
  mockRoutes(roomRoutes({ matchedOn: "indication_cue", protocol: TRAUMA, cue: "head injury", suggestion: "on" }));
  renderWithProviders(<RadiologyRoom search={{ machine: "CT-1", study: "S1" }} />);
  const card = await screen.findByTestId("protocol-card");
  expect(card).toHaveTextContent("CT brain, trauma");
  await userEvent.click(within(card).getByRole("button", { name: "Hide for me" }));
  await waitFor(() => { expect(bodiesOf("PUT /api/radiology/me/aids/protocol_suggestion")).toEqual([{ hidden: true }]); });
});

it("spec #1108 D3 (web): hidden for me, the console shows no suggestion and a short line to show it again", async () => {
  mockRoutes(roomRoutes({ matchedOn: null, protocol: null, cue: null, suggestion: "hidden_for_me" }));
  renderWithProviders(<RadiologyRoom search={{ machine: "CT-1", study: "S1" }} />);
  const line = await screen.findByTestId("protocol-hidden");
  expect(line).toHaveTextContent("Suggestion hidden for you");
  expect(screen.queryByTestId("protocol-card")).toBeNull();
  expect(screen.queryByTestId("protocol-cue")).toBeNull();
  /** The book's protocols are still there to choose from. */
  expect(screen.getByTestId("protocol-choice")).toBeInTheDocument();
  await userEvent.click(within(line).getByRole("button", { name: "Show" }));
  await waitFor(() => { expect(bodiesOf("PUT /api/radiology/me/aids/protocol_suggestion")).toEqual([{ hidden: false }]); });
});

it("spec #1108 D3 (web): switched off by the department, the console shows no suggestion and no hide control", async () => {
  mockRoutes(roomRoutes({ matchedOn: null, protocol: null, cue: null, suggestion: "off_department" }));
  renderWithProviders(<RadiologyRoom search={{ machine: "CT-1", study: "S1" }} />);
  await screen.findByTestId("protocol-choice");
  expect(screen.queryByTestId("protocol-card")).toBeNull();
  expect(screen.queryByTestId("protocol-hidden")).toBeNull();
  expect(screen.queryByRole("button", { name: "Hide for me" })).toBeNull();
});

/* ─────────────────────────────── D4 ─────────────────────────────── */

const FOLLOWUP = {
  followupId: "F1", studyId: "S9", accessionNo: "U2609100003", studyName: "USG abdomen", patientId: "P1", patientName: "Asha Devi",
  uhid: "HMS-1", source: "other", recommendation: "Repeat ultrasound in 6 months", intervalLabel: "6 months", dueOn: "2026-09-20",
  state: "open", overdue: false, signedAt: null, treatingDoctor: null,
};
const aids = (followup: { department: boolean; hiddenForMe: boolean }) => ({ aids: [
  { aid: "protocol_suggestion", department: true, hiddenForMe: false, visible: true },
  { aid: "followup_prompt", ...followup, visible: followup.department && !followup.hiddenForMe },
] });

it("spec #1108 D4 (web): where the doctor books follow-ups, the reminder can be hidden for me", async () => {
  mockRoutes({
    "GET /api/radiology/results": { status: 200, body: { rows: [] } },
    "GET /api/radiology/results/followups": { status: 200, body: { rows: [FOLLOWUP] } },
    "GET /api/radiology/me/aids": { status: 200, body: aids({ department: true, hiddenForMe: false }) },
    "PUT /api/radiology/me/aids/followup_prompt": { status: 200, body: { aid: "followup_prompt", hidden: true, changed: true } },
  });
  renderWithProviders(<ImagingResultsInbox />);
  const box = await screen.findByTestId("followups-to-book");
  await userEvent.click(await within(box).findByRole("button", { name: "Hide the reminder for me" }));
  await waitFor(() => { expect(bodiesOf("PUT /api/radiology/me/aids/followup_prompt")).toEqual([{ hidden: true }]); });
});

it("spec #1108 D4 (web): switched off by the department, the follow-ups list offers no personal control", async () => {
  mockRoutes({
    "GET /api/radiology/results": { status: 200, body: { rows: [] } },
    "GET /api/radiology/results/followups": { status: 200, body: { rows: [FOLLOWUP] } },
    "GET /api/radiology/me/aids": { status: 200, body: aids({ department: false, hiddenForMe: false }) },
  });
  renderWithProviders(<ImagingResultsInbox />);
  const box = await screen.findByTestId("followups-to-book");
  await waitFor(() => { expect(seen.some((s) => s.key === "GET /api/radiology/me/aids")).toBe(true); });
  expect(within(box).queryByRole("button", { name: "Hide the reminder for me" })).toBeNull();
  expect(within(box).queryByTestId("fu-prompt")).toBeNull();
  /** The follow-up itself is still there to book. */
  expect(within(box).getByText("Repeat ultrasound in 6 months")).toBeInTheDocument();
});
