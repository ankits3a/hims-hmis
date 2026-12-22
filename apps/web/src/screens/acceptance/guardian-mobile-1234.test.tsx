import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { setToken } from "../../lib/api";
import { renderWithProviders, stubFetch } from "../../test-utils";
import { PatientDetail } from "../patient-detail";

/**
 * ACCEPTANCE — issue #1234, spec docs/specs/1234-guardian-mobile-show-edit.md (owner APPROVED
 * 2026-12-22): the guardian's mobile has a logged Show in the left lane and in Edit details, and the
 * guardian's edit panel corrects it. D1–D4 are the server's, in apps/core/src/modules/patients/acceptance.
 */
vi.mock("@tanstack/react-router", () => ({
  useParams: () => ({ patientId: "p-1" }),
  useNavigate: () => vi.fn(),
}));

const PATIENT = {
  id: "p-1", uhid: "HMS0000012340", name: "Asha Devi", phone: null, altPhone: null,
  dob: null, dobEstimated: false, sex: "female", administrativeGender: "female",
  identityAssurance: "id_verified", addressLine: null, district: null, stateName: null, pincode: null,
  language: "hi", bloodGroup: null, isConfidential: false, alias: null, sensitiveContext: false,
  abhaAddress: null, abhaNumber: null, abhaVerificationStatus: null, abhaLinkToken: null, legacyUhid: null,
  qrVersion: 1, status: "active", mergedIntoPatientId: null, promotionalOptIn: false, deceasedAt: null,
  deathCertificateNo: null, createdAt: "2011-01-12T05:00:00.000Z",
};
const DESK = ["patients.read", "patients.register", "patients.update"];
const OLD_MOBILE = "9876501236";
const NEW_MOBILE = "9123404567";

/** A small server: it holds the full number, lists it masked, and gives it whole only to Show. */
function serve(permissions: string[]): void {
  let phone: string | null = OLD_MOBILE;
  setToken("t");
  stubFetch({
    "GET /api/auth/me": { actor: { type: "user", id: "u-1" }, permissions: { hospital: permissions, scoped: { department: {}, floor: {} } } },
    "GET /api/patients/p-1/profile": { patient: PATIENT, resolvedFrom: null },
    "GET /api/patients/p-1/allergies": { items: [] },
    "GET /api/patients/p-1/guardians": () => ({
      items: [{
        guardian: {
          id: "g-1", patientId: "p-1", name: "Sunita Kumar", relationship: "mother",
          phone: phone === null ? null : `•••••• ${phone.slice(-4)}`,
          idType: null, idNumberMasked: null, idVerified: false,
          authorityMessages: true, authorityConsents: true, authorityDsr: false, authorityBills: true,
          consentNote: null, validFrom: "2020-01-01T00:00:00.000Z", validTo: null, status: "active",
        },
        effectiveAuthority: { messages: true, consents: true, dsr: false, bills: true },
      }],
    }),
    "GET /api/patients/p-1/qr": { payload: "1.p-1.1.x", uhid: PATIENT.uhid, name: PATIENT.name, administrativeGender: "female", dob: null },
    "POST /api/patients/p-1/guardians/g-1/mobile-shown": () => ({ phone }),
    "PATCH /api/patients/p-1/guardians/g-1": (init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { phone?: string | null };
      if (body.phone !== undefined) phone = body.phone;
      return { ok: true };
    },
  });
}
const sent = (method: string): { url: string; body: Record<string, unknown> }[] =>
  vi.mocked(fetch).mock.calls
    .filter(([, init]) => init?.method === method)
    .map(([url, init]) => ({ url: String(url), body: init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, unknown> }));

const lane = async (): Promise<HTMLElement> => {
  const el = await screen.findByTestId("profile-lane");
  await within(el).findByText(/Sunita Kumar/);
  return el;
};
/** The Representative section of the "Edit details" drawer. */
const section = async (): Promise<HTMLElement> => {
  fireEvent.click(await screen.findByRole("button", { name: "Edit details" }));
  const drawer = await screen.findByTestId("edit-drawer");
  await within(drawer).findByText(/Sunita Kumar/);
  return drawer.querySelector<HTMLElement>("#pf-representative")!;
};
const showIn = (el: HTMLElement): HTMLElement | null => within(el).queryByRole("button", { name: /^Show/ });
/** Opens the guardian's edit panel and returns its (empty) mobile box. */
const openPanel = async (el: HTMLElement): Promise<HTMLInputElement> => {
  fireEvent.click(within(el).getByRole("button", { name: /^Edit/ }));
  return within(el).findByRole<HTMLInputElement>("textbox", { name: /mobile/i });
};

describe("#1234 — a guardian's mobile on the patient profile", () => {
  afterEach(() => { vi.unstubAllGlobals(); setToken(null); });

  it.each([["the left lane", lane], ["Edit details", section]])(
    "spec #1234 D5: in %s, Show reveals the number the server returned", async (_where, place) => {
      serve(DESK);
      renderWithProviders(<PatientDetail />);
      const el = await place();
      expect(el).toHaveTextContent("•••••• 1236");
      expect(document.body.textContent).not.toContain(OLD_MOBILE);
      fireEvent.click(showIn(el)!);
      await waitFor(() => expect(el).toHaveTextContent(OLD_MOBILE));
      expect(sent("POST").map((c) => c.url)).toEqual(["/api/patients/p-1/guardians/g-1/mobile-shown"]);
    });

  it("spec #1234 D5: a seat without the right sees the last 4 digits and no Show, in both places", async () => {
    serve(["patients.read", "patients.update"]);
    renderWithProviders(<PatientDetail />);
    for (const el of [await lane(), await section()]) {
      expect(el).toHaveTextContent("•••••• 1236");
      expect(showIn(el)).toBeNull();
    }
  });

  it("spec #1234 D6: a new number typed in the guardian's edit panel is saved, and the card shows its last 4 digits", async () => {
    serve(DESK);
    renderWithProviders(<PatientDetail />);
    const el = await section();
    const box = await openPanel(el);
    expect(box.value).toBe("");
    fireEvent.change(box, { target: { value: "+91 91234 04567" } });
    fireEvent.click(within(el).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(el).toHaveTextContent("•••••• 4567"));
    expect(el).not.toHaveTextContent("1236");
    expect(sent("PATCH")).toHaveLength(1);
    expect(sent("PATCH")[0]).toMatchObject({ url: "/api/patients/p-1/guardians/g-1", body: { phone: NEW_MOBILE } });
  });

  it("spec #1234 D7: an invalid number is refused in words beside the box and nothing is sent", async () => {
    serve(DESK);
    renderWithProviders(<PatientDetail />);
    const el = await section();
    const box = await openPanel(el);
    fireEvent.change(box, { target: { value: "12345" } });
    fireEvent.click(within(el).getByRole("button", { name: /^Save/ }));
    expect(await within(el).findByRole("alert")).toHaveTextContent(/10.digit/i);
    expect(box).toBeInTheDocument();
    expect(sent("PATCH")).toEqual([]);
  });

  it("spec #1234 D7: an empty box leaves the number unchanged when something else is saved", async () => {
    serve(DESK);
    renderWithProviders(<PatientDetail />);
    const el = await section();
    await openPanel(el);
    fireEvent.click(within(el).getByRole("checkbox", { name: "Data requests" }));
    fireEvent.click(within(el).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
    expect(sent("PATCH")[0]!.body).toMatchObject({ dsr: true });
    expect(sent("PATCH")[0]!.body).not.toHaveProperty("phone");
    expect(el).toHaveTextContent("•••••• 1236");
  });
});
