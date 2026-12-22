import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setToken } from "../lib/api";
import { renderWithProviders } from "../test-utils";
import { RadiologyStudy } from "./radiology-study";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useParams: () => ({ studyId: "S1" }),
}));

/**
 * PLAN 18a T9 — the study console.
 *
 * **The assertion that carries the weight is the waive button.** It is rendered from the row's OWN
 * `waivable` flag, which the server snapshotted at check-in from `gates.ts`'s constant. A
 * client-side list of waivable kinds would be a second copy of a statutory rule, and `form_f` is
 * the entry somebody would eventually add to it — so the test proves the button follows the server
 * and appears on one kind and not the other.
 */
type Reply = { status: number; body: unknown };
const calls: string[] = [];
/** 18b T2 — the bodies posted, keyed like `calls`, so a test can read what the console sent. */
const bodies: Record<string, unknown[]> = {};

function mockRoutes(handlers: Record<string, Reply>): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const key = `${init?.method ?? "GET"} ${raw.split("?")[0]!}`;
    calls.push(key);
    if (typeof init?.body === "string") (bodies[key] ??= []).push(JSON.parse(init.body));
    const reply = handlers[key];
    if (reply === undefined) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(reply.body), {
      status: reply.status, headers: { "Content-Type": "application/json" },
    });
  }));
}

const STUDY = {
  studyId: "S1", accessionNo: "X2608310001", status: "checked_in", priority: "routine",
  studyTypeCode: "USG-OBS-ANOMALY", scheduledAt: null, deviceResourceId: "D1",
  encounterNo: "V2608310001", patientId: "P1", patientName: "Asha Devi",
  formFRequired: true, restricted: true, ionising: false, contrastGiven: false,
  acquiredAt: null, authorisedBy: null, reports: [],
  studyInstanceUid: null, imageSource: null, mintedStudyInstanceUid: "2.25.42", views: [], canOpenImages: true,
};

const READINESS = {
  state: "checked_in", ready: false,
  gates: [
    { id: "g1", kind: "form_f", state: "open", waivable: false },
    { id: "g2", kind: "chaperone_present", state: "open", waivable: true },
  ],
  open: ["chaperone_present", "form_f"],
};

beforeEach(() => { setToken("t"); calls.length = 0; for (const k of Object.keys(bodies)) delete bodies[k]; });
afterEach(() => { vi.unstubAllGlobals(); });

it("renders a WAIVE control only where the SERVER said the gate is waivable", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: STUDY } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: READINESS },
  });
  renderWithProviders(<RadiologyStudy />);

  const chaperone = await screen.findByTestId("gate-chaperone_present");
  expect(chaperone.textContent).toContain("Waive");
  /** `form_f` is not waivable, and the client learned that from the row rather than from a list. */
  const formF = screen.getByTestId("gate-form_f");
  expect(formF.textContent).not.toContain("Waive");
});

/**
 * ═══ F49 (CLOSE REVIEW) — THE FLAG IS NOW A WAY IN, AND THAT IS THE ASSERTION ═══
 *
 * This used to assert a BADGE reading "Form F". The badge was accurate and useless: nothing in the
 * application navigated to `/pcpndt/form-f/$studyId`, so the screen told the technologist a
 * statutory form was required and offered no control that opened one, while `recordAcquired`
 * refused the scan without it. A test for the badge could not tell a working path from a dead end,
 * because the badge is identical either way — so the assertion is on the CONTROL now.
 */
it("F49: the Form F flag is a control that opens the form, not a badge that names a dead end", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: STUDY } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: READINESS },
  });
  renderWithProviders(<RadiologyStudy />);
  const open = await screen.findByRole("button", { name: /form f/i });
  expect(open).toBeInTheDocument();
});

/**
 * The refusal is the product. `form_f_missing` tells a technologist to go and open the register;
 * a re-worded "could not proceed" tells them to press the button again.
 */
it("shows a gate refusal verbatim, in words (#1224: the code is not on screen)", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: STUDY } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: READINESS },
    "POST /api/radiology/studies/S1/gates/form_f/satisfy": {
      status: 422,
      body: {
        statusCode: 422, code: "form_f_missing",
        message: "no Form F has been opened for this study — the PCPNDT register is the only way past this gate",
      },
    },
  });
  renderWithProviders(<RadiologyStudy />);
  const formF = await screen.findByTestId("gate-form_f");
  await userEvent.click(formF.querySelector("button")!);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(/the PCPNDT register is the only way past this gate/);
  expect(alert).not.toHaveTextContent("form_f_missing");
});

it("says the study is ready when the server reports no open gates", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, status: "ready" } } },
    "GET /api/radiology/studies/S1/readiness": {
      status: 200,
      body: { state: "ready", ready: true, gates: [{ id: "g1", kind: "form_f", state: "satisfied", waivable: false }], open: [] },
    },
  });
  renderWithProviders(<RadiologyStudy />);
  expect(await screen.findByRole("status")).toHaveTextContent(/ready/i);
});

/**
 * 18b T2 / D3 / D8 — the console sends the SERVER's minted UID for a PACS acquisition (the value
 * the worklist offered the modality) and sends no UID at all when there are no DICOM images. A
 * client that minted its own would hand the PACS a second identity for one study.
 */
it("18b T2: pre-fills the minted Study Instance UID for a PACS acquisition and omits it for no images", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, status: "in_acquisition" } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: { state: "in_acquisition", ready: true, gates: [], open: [] } },
    "POST /api/radiology/studies/S1/acquisition/acquired": { status: 201, body: { studyId: "S1", accessionNo: "X2608310001", studyInstanceUid: "2.25.42", billDecisionIds: [] } },
  });
  renderWithProviders(<RadiologyStudy />);
  const field = await screen.findByLabelText(/study instance uid/i);
  expect(field).toHaveValue("2.25.42");
  await userEvent.click(screen.getByRole("button", { name: /record acquired/i }));
  expect(bodies["POST /api/radiology/studies/S1/acquisition/acquired"]?.[0])
    .toEqual({ imageSource: "pacs", studyInstanceUid: "2.25.42" });

  await userEvent.click(screen.getByLabelText(/no dicom images/i));
  expect(screen.queryByLabelText(/study instance uid/i)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /record acquired/i }));
  expect(bodies["POST /api/radiology/studies/S1/acquisition/acquired"]?.[1]).toEqual({ imageSource: "no_pacs_images" });
});

it("18b T2: once acquired, the recorded UID is shown and the source choice is gone", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, status: "acquired", acquiredAt: "2026-08-31T09:30:00.000Z", imageSource: "pacs", studyInstanceUid: "1.2.826.0.1.3680043.9.7.1" } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: { state: "acquired", ready: true, gates: [], open: [] } },
  });
  renderWithProviders(<RadiologyStudy />);
  expect(await screen.findByTestId("study-uid-recorded")).toHaveTextContent("1.2.826.0.1.3680043.9.7.1");
  expect(screen.queryByLabelText(/study instance uid/i)).not.toBeInTheDocument();
});

/** Close review C5 — a study acquired WITHOUT DICOM is acquired: no source radio, no minted UID, no viewer. */
it("close review C5: a no-DICOM acquisition shows its state and offers neither the radio nor the viewer", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, status: "acquired", acquiredAt: "2026-08-31T09:30:00.000Z", imageSource: "no_pacs_images", studyInstanceUid: null } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: { state: "acquired", ready: true, gates: [], open: [] } },
  });
  renderWithProviders(<RadiologyStudy />);
  expect(await screen.findByTestId("study-uid-recorded")).toHaveTextContent(/no dicom images/i);
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /open images/i })).not.toBeInTheDocument();
});

/** Close review B4 — the receptionist holds the worklist but no report: the server says no, the button is not there. */
it("close review B4: no 'Open images' when the server says this reader may not", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, status: "acquired", acquiredAt: "2026-08-31T09:30:00.000Z", imageSource: "pacs", studyInstanceUid: "2.25.42", canOpenImages: false } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: { state: "acquired", ready: true, gates: [], open: [] } },
  });
  renderWithProviders(<RadiologyStudy />);
  await screen.findByTestId("study-uid-recorded");
  expect(screen.queryByRole("button", { name: /open images/i })).not.toBeInTheDocument();
});

/**
 * 18b T3 / D6 — the console asks the SERVER for the viewer URL and opens what comes back; it never
 * builds the link, because the row, the event and the PHI line are written on the way.
 */
it("18b T3: opening the images posts to the door and opens the URL the server returned, in a new tab", async () => {
  const opened = vi.fn();
  vi.stubGlobal("open", opened);
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, status: "acquired", acquiredAt: "2026-08-31T09:30:00.000Z", imageSource: "pacs", studyInstanceUid: "2.25.42", views: [{ id: "v1", viewerId: "01J6ZK8Q3W9X2Y4V5T6R7S8P9N", viewerName: "Dr Rao", via: "external_pacs", viewedAt: "2026-08-31T09:00:00.000Z" }] } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: { state: "acquired", ready: true, gates: [], open: [] } },
    "POST /api/radiology/studies/S1/images/open": { status: 201, body: { url: "https://pacs.example.org/viewer?AccessionNumber=X2608310001", viewId: "v2", studyInstanceUid: "2.25.42" } },
  });
  renderWithProviders(<RadiologyStudy />);
  expect(await screen.findByTestId("image-views")).toHaveTextContent(/1.*Dr Rao/); // C6 — a name, not the ULID
  await userEvent.click(screen.getByRole("button", { name: /open images/i }));
  expect(calls).toContain("POST /api/radiology/studies/S1/images/open");
  expect(opened).toHaveBeenCalledWith("https://pacs.example.org/viewer?AccessionNumber=X2608310001", "_blank", "noopener,noreferrer");
});

it("18b T3: a refusal from the door is shown in its words (#1224: not its code), and nothing opens", async () => {
  const opened = vi.fn();
  vi.stubGlobal("open", opened);
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, status: "acquired", acquiredAt: "2026-08-31T09:30:00.000Z", imageSource: "pacs", studyInstanceUid: "2.25.42" } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: { state: "acquired", ready: true, gates: [], open: [] } },
    "POST /api/radiology/studies/S1/images/open": { status: 409, body: { statusCode: 409, code: "pacs_not_configured", message: "no viewer is published" } },
  });
  renderWithProviders(<RadiologyStudy />);
  await userEvent.click(await screen.findByRole("button", { name: /open images/i }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(/no viewer is published/);
  expect(alert).not.toHaveTextContent("pacs_not_configured");
  expect(opened).not.toHaveBeenCalled();
});

/* ═══════════ PLAN 18c T3 / D8 / O4 — THE CUMULATIVE-DOSE NUDGE ═══════════ */

const CUMULATIVE = "GET /api/aerb/doses/patient/P1";

/**
 * O4's ruling in one screen: *"nudge, not block"*. The line appears, it names the count and the
 * exceedances, and **nothing on this screen is disabled by it** — the decision belongs to the
 * radiologist holding the referral.
 */
it("18c T3: an ionising study shows the patient's twelve-month history, and blocks nothing", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, ionising: true, studyTypeCode: "CT-HEAD" } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: READINESS },
    [CUMULATIVE]: { status: 200, body: {
      patientId: "P1", months: 12, studyCount: 6, totalDlp: "7200.000", totalDap: null,
      totalFluoroSeconds: null, overDrlCount: 2, lastOccurredAt: "2026-06-10T00:00:00.000Z",
    } },
  });
  renderWithProviders(<RadiologyStudy />);
  const nudge = await screen.findByTestId("dose-cumulative");
  expect(nudge).toHaveTextContent("6");
  expect(nudge).toHaveTextContent("2");
  expect(nudge).toHaveTextContent("7200.000 mGy·cm");
  /** Nothing is disabled and nothing is an alert: it is a line of text, which is the whole ruling. */
  expect(nudge).not.toHaveAttribute("role", "alert");
});

it("18c T3: a NON-ionising study asks nothing and shows no line — an ultrasound accumulates no dose", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: STUDY } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: READINESS },
  });
  renderWithProviders(<RadiologyStudy />);
  await screen.findByText(/X2608310001/);
  expect(screen.queryByTestId("dose-cumulative")).not.toBeInTheDocument();
  expect(calls.some((c) => c.includes("/aerb/doses"))).toBe(false);
});

/**
 * A reader without `aerb.doses.read` sees NO LINE rather than an error. A permission they do not
 * hold is not a problem they can fix, and an alert about it on a study console is noise at the
 * exact moment a radiologist is reading a scan.
 */
it("18c T3: a reader refused the dose read sees no line and no error", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, ionising: true } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: READINESS },
    [CUMULATIVE]: { status: 403, body: { statusCode: 403, code: "not_appointed", message: "forbidden" } },
  });
  renderWithProviders(<RadiologyStudy />);
  await screen.findByText(/X2608310001/);
  expect(screen.queryByTestId("dose-cumulative")).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

/**
 * PASS 2 — the fix that added DAP and fluoroscopy to the nudge shipped with NO test: the only
 * fixture in the tree sets both to null, so both new branches were dead to the suite. D5's whole
 * point is that the cath lab (63) writes this register through the same `recordDose`, and its
 * patients have no DLP at all — the case that used to print "6 examinations — —".
 */
it("18c T3: a patient with fluoroscopy and no CT gets their DAP and time, not a dash", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, ionising: true } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: READINESS },
    [CUMULATIVE]: { status: 200, body: {
      patientId: "P1", months: 12, studyCount: 6, totalDlp: null, totalDap: "12.500",
      totalFluoroSeconds: 480, overDrlCount: 0, lastOccurredAt: "2026-06-10T00:00:00.000Z",
    } },
  });
  renderWithProviders(<RadiologyStudy />);
  const nudge = await screen.findByTestId("dose-cumulative");
  expect(nudge).toHaveTextContent("12.500 Gy·cm²");
  expect(nudge).toHaveTextContent("480 s");
  /** The dash the old code printed for the whole total; the sentence's own em-dash separator stays. */
  expect(nudge.textContent).not.toMatch(/months\s+—\s+—/);
});

/** And every total together, each with its own unit — DAP is not measured in DLP's. */
it("18c T3: renders each total with its own unit", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, ionising: true } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: READINESS },
    [CUMULATIVE]: { status: 200, body: {
      patientId: "P1", months: 12, studyCount: 3, totalDlp: "7200.000", totalDap: "1.250",
      totalFluoroSeconds: 60, overDrlCount: 1, lastOccurredAt: "2026-06-10T00:00:00.000Z",
    } },
  });
  renderWithProviders(<RadiologyStudy />);
  const nudge = await screen.findByTestId("dose-cumulative");
  expect(nudge).toHaveTextContent("7200.000 mGy·cm");
  expect(nudge).toHaveTextContent("1.250 Gy·cm²");
  expect(nudge).toHaveTextContent("60 s");
});

/** A patient with no ionising history at all gets no line — zero is not worth a sentence. */
it("18c T3: a first-ever ionising examination shows no line", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, ionising: true } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: READINESS },
    [CUMULATIVE]: { status: 200, body: {
      patientId: "P1", months: 12, studyCount: 0, totalDlp: null, totalDap: null,
      totalFluoroSeconds: null, overDrlCount: 0, lastOccurredAt: null,
    } },
  });
  renderWithProviders(<RadiologyStudy />);
  await screen.findByText(/X2608310001/);
  expect(screen.queryByTestId("dose-cumulative")).not.toBeInTheDocument();
});

/**
 * 18-S RS12 — the archive's word on the study: an OHIF link (StudyInstanceUIDs=) opens in a new tab
 * exactly as the server built it, and the console says what the archive holds.
 */
it("18-S RS12: the console shows what the archive holds and opens the OHIF URL the server built", async () => {
  const opened = vi.fn();
  vi.stubGlobal("open", opened);
  const ohif = "https://pacs.hospital.in/ohif/viewer?StudyInstanceUIDs=1.2.840.1";
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, status: "acquired", acquiredAt: "2026-08-31T09:30:00.000Z", imageSource: "pacs", studyInstanceUid: "1.2.840.1", archive: { arrivedAt: "2026-08-31T09:32:00.000Z", seriesCount: 3, instanceCount: 212 } } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: { state: "acquired", ready: true, gates: [], open: [] } },
    "POST /api/radiology/studies/S1/images/open": { status: 201, body: { url: ohif, viewId: "v3", studyInstanceUid: "1.2.840.1", viewer: "ohif" } },
  });
  renderWithProviders(<RadiologyStudy />);
  expect(await screen.findByTestId("archive-state")).toHaveTextContent("In the archive: 3 series, 212 images, since 31 Aug, 15:02");
  await userEvent.click(screen.getByRole("button", { name: /open images/i }));
  expect(opened).toHaveBeenCalledWith(ohif, "_blank", "noopener,noreferrer");
});

it("18-S RS12: a pacs study the archive has not reported says so", async () => {
  mockRoutes({
    "GET /api/radiology/studies/S1": { status: 200, body: { study: { ...STUDY, status: "acquired", acquiredAt: "2026-08-31T09:30:00.000Z", imageSource: "pacs", studyInstanceUid: "2.25.42", archive: null } } },
    "GET /api/radiology/studies/S1/readiness": { status: 200, body: { state: "acquired", ready: true, gates: [], open: [] } },
  });
  renderWithProviders(<RadiologyStudy />);
  expect(await screen.findByTestId("archive-state")).toHaveTextContent("Not in the archive yet");
});

/**
 * 18-S RS5 T3 — the console's gate evidence is a FORM per kind, not a JSON textarea. The identity
 * form sends the exact `identity_two_factor` shape; the value is the server's to compare.
 */
it("RS5: there is no JSON evidence box — Satisfy opens the gate's own form, which sends the typed evidence", async () => {
  const PREP_VIEW = {
    study: {
      studyId: "S1", accessionNo: "X2608310001", status: "checked_in", priority: "routine", studyTypeCode: "USG-OBS-ANOMALY",
      studyTypeName: "Obstetric anomaly scan", modality: "usg", ionising: false, contrastOption: "none", laterality: "na",
      lateralityApplicable: false, encounterNo: "V2608310001", scheduledAt: null, deviceCode: "US-2", formFRequired: true,
    },
    patient: { id: "P1", name: "Asha Devi", uhid: "HMS-00000001-5", sex: "female", dob: "1996-01-01", ageYears: 30 },
    allergies: [], weight: null,
    kidney: { creatinine: null, egfr: null, validDays: 30, ceilingUmolL: 176.8, hydrationInstruction: "x", metforminNote: "y" },
    lmpDate: null,
    gates: [{ id: "g0", kind: "identity_two_factor", state: "open", waivable: false, room: true, neverWaive: true, neverOverride: false, evidence: null, satisfiedAt: null, override: null, asked: null }],
    guardians: [], staff: [], contrast: { administrations: [], reactions: [] },
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const key = `${init?.method ?? "GET"} ${raw.split("?")[0]!}`;
    calls.push(key);
    if (typeof init?.body === "string") (bodies[key] ??= []).push(JSON.parse(init.body));
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (key === "GET /api/auth/me") return json({ actor: { type: "user", id: "u-rt" }, permissions: { hospital: ["radiology.gates.satisfy"], scoped: { department: {}, floor: {} } } });
    if (key === "GET /api/radiology/studies/S1") return json({ study: STUDY });
    if (key === "GET /api/radiology/studies/S1/readiness") {
      return json({ state: "checked_in", ready: false, gates: [{ id: "g0", kind: "identity_two_factor", state: "open", waivable: false }], open: ["identity_two_factor"] });
    }
    if (key === "GET /api/radiology/prep/studies/S1") return json({ view: PREP_VIEW });
    if (key === "POST /api/radiology/studies/S1/gates/identity_two_factor/satisfy") return json({ state: "satisfied" });
    return new Response("{}", { status: 404 });
  }));
  renderWithProviders(<RadiologyStudy />);
  const row = await screen.findByTestId("gate-identity_two_factor");
  expect(document.querySelector("textarea")).toBeNull();
  await userEvent.click(within(row).getByRole("button", { name: "Satisfy" }));
  const value = await within(row).findByTestId("identity-value");
  await userEvent.type(value, "HMS-00000001-5");
  await userEvent.click(within(row).getByTestId("gate-submit"));
  await vi.waitFor(() => expect(bodies["POST /api/radiology/studies/S1/gates/identity_two_factor/satisfy"])
    .toEqual([{ secondIdentifier: "uhid", value: "HMS-00000001-5", nameStated: true }]));
});
