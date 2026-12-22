import {
  Link, Outlet, createRootRoute, createRoute, createRouter, redirect, useNavigate, useRouterState,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getToken } from "./lib/api";
import { heldAnywhere, useAuth } from "./lib/auth";
import { shownInMode, useLabMode } from "./lib/lab-mode";
import type { LabMode } from "./lib/lab-mode";
import { KeyboardProvider, ShortcutLegend, useSearchKeycap } from "./lib/keyboard";
import { PaletteProvider, usePalette } from "./components/command-palette";
import { switchLanguage } from "./lib/i18n";
import { applyTheme, setTheme, storedTheme } from "./lib/theme";
import { istClock, istDateLabel } from "./screens/desk-one/model";
import i18next from "./lib/i18n";
import { AlertsBell } from "./components/alerts-bell";
import { PrintingPanelHost, openPrintingPanel } from "./components/printing-panel";
import { ModeBanner } from "./components/mode-banner";
import { AadhaarSticker } from "./components/aadhaar-sticker";
import { LoginScreen } from "./screens/login";
import "./styles/paper-pine.css";
import "./styles/shell.css";
import { PatientInHandProvider } from "./lib/patient-in-hand";
import { PatientStrip } from "./components/patient-strip";
import { Desk } from "./screens/desk";
import { MyDay } from "./screens/my-day";
import { MyLeave } from "./screens/my-leave";
import { MyTasks } from "./screens/my-tasks";
import { TasksBoard } from "./screens/tasks-board";
import { BmwBoard } from "./screens/bmw-board";
import { BmwHandle } from "./screens/bmw-handle";
import { BmwReports } from "./screens/bmw-reports";
import { LinenBoard } from "./screens/linen-board";
import { LinenHandle } from "./screens/linen-handle";
import { LinenPlant } from "./screens/linen-plant";
import { LinenRounds } from "./screens/linen-rounds";
import { LinenStore } from "./screens/linen-store";
import { LinenSetup } from "./screens/linen-setup";
import { LinenUniforms } from "./screens/linen-uniforms";
import { LinenVendor } from "./screens/linen-vendor";
import { DietConsults } from "./screens/diet-consults";
import { DietKitchen } from "./screens/diet-kitchen";
import { DietWard } from "./screens/diet-ward";
import { HousekeepingBoard } from "./screens/housekeeping-board";
import { CanteenBed } from "./screens/canteen-bed";
import { CanteenClose } from "./screens/canteen-close";
import { CanteenFinance } from "./screens/canteen-finance";
import { CanteenSetup } from "./screens/canteen-setup";
import { CanteenTill } from "./screens/canteen-till";
import { HkRota } from "./screens/hk-rota";
import { HkSetup } from "./screens/hk-setup";
import { HkReports } from "./screens/hk-reports";
import { DoorRequest } from "./screens/door-request";
import { MaintenanceBoard } from "./screens/maintenance-board";
import { TransportBoard } from "./screens/transport-board";
import { TransportRequest } from "./screens/transport-request";
import { StaffReports } from "./screens/staff-reports";
import { CopilotHealthScreen } from "./screens/copilot-health";
import { CrkFormularyScreen } from "./screens/crk-formulary";
import { IpdBeds } from "./screens/ipd-beds";
import { ErBoardScreen } from "./screens/er-board";
import { ErDesk } from "./screens/er-desk";
import { ErTriage } from "./screens/er-triage";
import { ErPatient } from "./screens/er-patient";
import { ErMlc } from "./screens/er-mlc";
import { ErBillScreen } from "./screens/er-bill";
import { ErCodesScreen } from "./screens/er-codes";
import { ErMciScreen } from "./screens/er-mci";
import { IcuHalls, IcuStation } from "./screens/icu-station";
import { IcuBed } from "./screens/icu-bed";
import { IcuChart } from "./screens/icu-chart";
import { IcuMyBeds, IcuNight } from "./screens/icu-phone";
import { IcuIncharge, IcuRequests } from "./screens/icu-desk";
import { IpdAdmit } from "./screens/ipd-admit";
import { IpdPasses } from "./screens/ipd-passes";
import { PassesScan } from "./screens/passes-scan";
import { IpdBill } from "./screens/ipd-bill";
import { IpdHandovers } from "./screens/ipd-handovers";
import { IpdWard } from "./screens/ipd-ward";
import { IpdMyShift } from "./screens/ipd-my-shift";
import { IpdWardAssign } from "./screens/ipd-ward-assign";
import { IpdWardCockpit } from "./screens/ipd-ward-cockpit";
import { IpdWardSafetyScreen } from "./screens/ipd-ward-safety";
import { IpdBillDesk } from "./screens/ipd-bill-desk";
import { IpdTpa } from "./screens/ipd-tpa";
import { IpdDischarge } from "./screens/ipd-discharge";
import { FamilyPage } from "./screens/ipd-family";
import { IpdFamilyCallbacks } from "./screens/ipd-family-callbacks";
import { IpdRoundPatientRoute, IpdRounds } from "./screens/ipd-rounds";
import { IpdMar } from "./screens/ipd-mar";
import { IpdNarcotics } from "./screens/ipd-narcotics";
import { IpdPharmacy } from "./screens/ipd-pharmacy";
import { CopilotNoticeHost } from "./components/copilot-notice";
import { OpdReportScreen } from "./screens/opd-report";
import { DeskOne } from "./screens/desk-one/desk-one";
import { SeatShell } from "./screens/desk-one/seat-shell";
import { CounterFigures } from "./screens/counter-figures";
import { PatientDetail } from "./screens/patient-detail";
import { MergeReview } from "./screens/merge-review";
import { ApprovalsInbox } from "./screens/approvals-inbox";
import { MyReach } from "./screens/my-reach";
import { RosterOnNow } from "./screens/roster-on-now";
import { RosterMonth } from "./screens/roster-month";
import { RosterMyDuties } from "./screens/roster-my-duties";
import { DoctorDeskTower } from "./screens/doctor-desk-tower";
import { DoctorDeskBriefs } from "./screens/doctor-desk-briefs";
import { DoctorDeskOpd } from "./screens/doctor-desk-opd";
import { DoctorLanding } from "./screens/doctor-desk-landing";
import { DoctorDeskUnit } from "./screens/doctor-desk-unit";
import { DoctorDeskNow } from "./screens/doctor-desk-now";
import { DoctorDeskProfessor } from "./screens/doctor-desk-professor";
import { DoctorDeskRatings } from "./screens/doctor-desk-ratings";
import { DoctorDeskReport } from "./screens/doctor-desk-report";
import { DoctorDeskBeds } from "./screens/doctor-desk-beds";
import { DoctorDeskRound } from "./screens/doctor-desk-round";
import { RosterEvidence } from "./screens/roster-evidence";
import { RosterAebas } from "./screens/roster-aebas";
import { OpdAdmin } from "./screens/opd-admin";
import { OpdAppointments } from "./screens/opd-appointments";
import { OpdDesk } from "./screens/opd-desk";
import { SlipCapture } from "./screens/slip-capture";
import { VitalsBay } from "./screens/vitals-bay";
import { OpdConsult } from "./screens/opd-consult";
import { OpdDisplay } from "./screens/opd-display";
import { OpdScribe } from "./screens/opd-scribe";
import { PaperConsults } from "./screens/paper-consults";
import { OpdSets } from "./screens/opd-phone-consult";
import { BillingCounter } from "./screens/billing-counter";
import { BillingDues } from "./screens/billing-dues";
import { BillingSession } from "./screens/billing-session";
import { BillingOffice } from "./screens/billing-office";
import { AdminWorkflows } from "./screens/admin-workflows";
import { OpsMode } from "./screens/ops-mode";
import { HrStaff } from "./screens/hr-staff";
import { HrTraining } from "./screens/hr-training";
import { HrRequests } from "./screens/hr-requests";
import { HrCases } from "./screens/hr-cases";
import { HrOccHealth } from "./screens/hr-occhealth";
import { HrOvertime } from "./screens/hr-overtime";
import { MyHr } from "./screens/my-hr";
import { AdminUsers } from "./screens/admin-users";
import { AttendanceLinks } from "./screens/attendance-links";
import { AttendanceRegister } from "./screens/attendance-register";
import { CampsHome } from "./screens/camps";
import { CampDay } from "./screens/camp-day";
import { StoresSetup } from "./screens/stores-desk";
import { StoresHome } from "./screens/stores-today";
import { StoresStock } from "./screens/stores-stock";
import { StoresLanding } from "./components/stores/stores-landing";
import { StoresShelf } from "./screens/stores-shelf";
import { StoresApprove, StoresPick, StoresPorter, StoresReceive, StoresTicketTimeline } from "./screens/stores-tickets";
import { StoresGate, StoresPasses } from "./screens/stores-gate";
import { StoresRequests } from "./screens/stores-requests";
import { StoresGoodsIn } from "./screens/stores-goods-in";
import { StoresCounts } from "./screens/stores-counts";
import { StoresTower } from "./screens/stores-tower";
import { StoresAssetList, StoresAssetPassport, StoresCondemnSign, StoresTagUnits, StoresVerificationRound } from "./screens/stores-assets";
import { StoresBuy } from "./screens/stores-buy";
import { StoresPayDesk } from "./screens/stores-pay";
import { StoresServices } from "./screens/stores-services";
import { StoresTopUp } from "./screens/stores-topup";
import { StoresParSuggestions } from "./screens/stores-par";
import { StoresBulk } from "./screens/stores-bulk";
import { ChangePassword } from "./screens/change-password";
import { OpsDowntimeKit } from "./screens/ops-downtime-kit";
import { CounterInstruments } from "./screens/counter-instruments";
import { InstrumentReconcile } from "./screens/instrument-reconcile";
import { PartnerReceivables } from "./screens/partner-receivables";
import { PartnerPnl } from "./screens/partner-pnl";
import { OtList } from "./screens/ot-list";
import { OtBook } from "./screens/ot-book";
import { OtCockpit } from "./screens/ot-cockpit";
import { OtRecovery } from "./screens/ot-recovery";
import { OutsideTests } from "./screens/outside-tests";
import { LabDesk } from "./screens/lab-desk";
import { PharmacyAuthorise } from "./screens/pharmacy-authorise";
import { PharmacyDesk } from "./screens/pharmacy-desk/pharmacy-desk";
import { PharmacyDisplay } from "./screens/pharmacy-display";
import { PharmacyOffice, PharmacyOfficeReports } from "./screens/pharmacy-office/pharmacy-office";
import { OFFICE_GRANTS, OFFICE_REDIRECTS } from "./screens/pharmacy-office/pages";
import { PharmacyLeakage } from "./screens/pharmacy-leakage";
import { PharmacyRetail } from "./screens/pharmacy-retail";
import { DESK_VIEWS, RadiologyReception } from "./screens/radiology-reception";
import type { DeskView } from "./screens/radiology-reception";
import { RadiologyWorklistDoor } from "./screens/radiology-worklist";
import { RadiologyReading } from "./screens/radiology-reading";
import { RadiologyRoom, ROOM_VIEWS } from "./screens/radiology-room";
import type { RoomViewKey } from "./screens/radiology-room";
import { RadiologyReports } from "./screens/radiology-reports";
import { RadiologyDisplay } from "./screens/radiology-display";
import { RadiologySetup, SETUP_VIEWS } from "./screens/radiology-setup";
import type { SetupView } from "./screens/radiology-setup";
import { RadiologyPrep } from "./screens/radiology-prep";
import { RadiologyUsg, USG_VIEWS } from "./screens/radiology-usg";
import type { UsgView } from "./screens/radiology-usg";
import { HOD_VIEWS, RadiologyHod } from "./screens/radiology-hod";
import type { HodView } from "./screens/radiology-hod";
import { PcpndtFormF } from "./screens/pcpndt-form-f";
import { RadiationSafety } from "./screens/radiation-safety";
import { LabCollection } from "./screens/lab-collection";
import { LabBench } from "./screens/lab-bench";
import { LabVerify } from "./screens/lab-verify";
import { LabReports } from "./screens/lab-reports";
import { LabQuick } from "./screens/lab-quick";
import { LabQBench, LabQCollect, LabQReports } from "./screens/lab-qchain";
import { HospitalNumbers, NUMBERS_TABS } from "./screens/hospital-numbers";
import type { NumbersTab } from "./screens/hospital-numbers";

/**
 * PLAN 11h T6 — the shell's navigation, PAIRED WITH THE PERMISSION EACH SCREEN'S ROUTE ACTUALLY
 * GUARDS ON. The strings match the `menu` entries the server's module manifests declare, which is
 * where the authoritative pairing lives (`syncPermissions` walks the same list); this table is the
 * client's copy of that pairing and nothing more. A link rendered here still reaches a guarded
 * route — hiding it is courtesy, not security.
 */
/**
 * PLAN 07b T8 — THE NAV IS GROUPED, AND THE GROUP IS THE ONLY THING ADDED.
 *
 * `path` and `permission` still match `ModuleManifest.menu` exactly — `nav-parity.test.ts` compares
 * those two and nothing else, which is why a third field can be added here without touching the
 * server's copy. What changes is what a person SEES: twenty-seven links in one undifferentiated row
 * is a list you read every time rather than a place you know your way around, and a holder of three
 * roles got more of that row rather than a better one.
 *
 * `desk` comes first and holds exactly one entry. That is the point of it: the counter is where a
 * one-person desk works, and it should not be the ninth thing in a row of similar-looking words.
 */
/*
 * 2026-10-01 (owner: "yes, split OPD") — `opd` had grown to thirty-two places for an owner-shaped
 * grant: imaging, the laboratory, the theatre and the pharmacy all sat under a word that names none
 * of them. Each is its own group now, in the order a patient meets them. `stores` is gone with it:
 * its one remaining place, the pharmacy office, belongs beside the pharmacy desk.
 */
/*
 * #1154 (owner 2026-12-10, spec item 1) — `stores` IS BACK, AS THE NON-DRUG STORES' OWN GROUP, beside the pharmacy.
 * The 2026-10-01 note above removed a `stores` group that held only the pharmacy office; since then the Stores
 * module's screens sat under Admin and Desk, nine rows among unrelated ones. Each person now sees their own jobs
 * here and nowhere else; the pharmacy office stays under Pharmacy, the paying desk moves to Billing.
 */
type NavGroup = "desk" | "patients" | "opd" | "wards" | "imaging" | "lab" | "theatre" | "pharmacy" | "stores" | "services" | "billing" | "admin";
/** Reading order is the order a desk WORKS in — the counter first, administration last. */
const NAV_GROUPS: readonly NavGroup[] = ["desk", "patients", "opd", "wards", "imaging", "lab", "theatre", "pharmacy", "stores", "services", "billing", "admin"];
/**
 * GAP-CLOSURE B3 — `anyOf`: a row that ALSO shows for a holder of any of these. `permission` stays the
 * manifest's own pairing (`nav-parity.test.ts` compares it); `anyOf` is only for a screen that gathers
 * several — the pharmacy office, whose menu entries each keep their old row's permission.
 */
/** Owner 2026-10-12 — `labMode`: a lab menu shown only while the lab runs that mode (`lib/lab-mode.ts`). */
/**
 * Stores UX pass (walk finding 13) — `anyScope`: a row that ALSO shows for a holder of any of these at ANY scope,
 * department or floor included (`heldAnywhere`). `can()` reads hospital scope only, so a ward's store in-charge or
 * a department's HOD had no way into Stores but a typed URL. Presentation only: the server asks each grant at the
 * department it acts on.
 */
/** `module` — decision 0085: an entry drawn only while that switchable module is on (`useAuth().moduleOn`). */
/**
 * #1154 (R2) — `notWith`: a row NOT shown to a holder (hospital scope) of any of these, because a screen they have
 * carries its work already (the control tower's lanes are the materials head's and the storekeeper's Today).
 */
type NavEntry = {
  to: string; label: string; permission: string; group: NavGroup; anyOf?: readonly string[]; anyScope?: readonly string[]; labMode?: LabMode | "never";
  module?: string;
  notWith?: readonly string[];
};
const navVisible = (e: NavEntry, can: (p: string) => boolean, anywhere: (p: string) => boolean = can): boolean =>
  (can(e.permission) || (e.anyOf ?? []).some((p) => can(p)) || (e.anyScope ?? []).some((p) => anywhere(p)))
  && !(e.notWith ?? []).some((p) => can(p));
/**
 * Past this many places the bar stops being a row and becomes a wall: an owner-shaped grant drew
 * fifty links over seven lines, 250 px of menu above every screen (measured at 1280 px, 2026-10-01).
 * So a person holding more than this gets one button per group, each opening its places beneath the
 * bar. A front desk holds seven and keeps the flat row — no click between a clerk and their screen.
 */
const NAV_FOLD_AT = 10;
const NAV: readonly NavEntry[] = [
  // PLAN 07b T3 — the counter, first in the row for the reason `otManifest`-style menus give: it is
  // the screen a one-person desk lives on. Path and permission match `opdManifest.menu` exactly,
  // which `nav-parity.test.ts` enforces rather than trusts.
  //
  // FD-2 — THIS ROW IS NOW THE ONLY ONE. RC-3 D1 put a second row here, `/counter/seat`, so the
  // owner could compare the shipped counter with Desk One side by side. That comparison is over and
  // the owner ruled for the seat, so the second row is gone with the screen it pointed at. Two nav
  // links reading "Counter" and "Registration counter (new)" for one job is how the owner ended up
  // on the wrong one — a nav is a list of places, and a place should appear in it once.
  /*
    ═══ FD-25 — DESK ONE IS OFF THE NAV, AND STILL SERVES. OWNER RULING, 2026-09-05 ═══
    (SUPERSEDED 2026-10-01 — see the block below this one. Kept because it says why the row left.)

    The handoff's §3.2 asked whether `/counter` should be deleted now that the three seats it used
    to combine exist separately. The owner ruled: keep it working, keep it out of the nav.

    That is the right shape and worth writing down, because the row and the route answer different
    questions. THE ROW is a recommendation — "here is where you work" — and offering four front-desk
    entries to a clerk who works at one is how a nav stops being read. THE ROUTE is a capability, and
    Desk One is the screen a ONE-PERSON front desk actually wants: one operator doing registration,
    booking and cash without changing screens between patients. Deleting it would take that away
    from every small deployment to tidy a menu.

    So the row goes and the route stays. It is still reachable by URL, and — deliberately — from the
    command palette (`components/command-palette.tsx`), which is a search rather than a menu: a
    person who knows they want Desk One finds it by asking for it, and a person who does not is
    never offered a fourth door they did not need.
  */
  /*
    ═══ THE ROW IS BACK. OWNER, 2026-10-01, ON STAGING ═══

    *"On the dashboard screen of Front Desk staff, I can't see any menu items that would open
    /counter."* Read the paragraph above as history. Its bet was that a person who wants Desk One
    asks the palette for it; the front desk's own owner looked at the menu instead and found no
    door. A screen the hospital's one-person desk works on all day cannot be reachable only by
    people who already know its name.

    So Desk One leads the desk group, on `opd.visits.open` — `opdManifest.menu`'s own pairing, which
    never left. It reads "Desk One", not "Counter": `nav.billing` is already "Counter", and two rows
    with one word is the FD-1 defect `shell-nav.test.tsx` guards. A registration-only clerk still is
    not offered it; they would 403 on arrival.
  */
  { to: "/counter", label: "nav.counterDesk", permission: "opd.visits.open", group: "desk" },
  /*
    FD-25 — AND THE SECOND DESK ROW, WHICH IS NOT THE TWO-DOORS DEFECT ABOVE.

    The comment above forbids a second row for ONE JOB. This is a second row for a second SEAT, and
    the distinction is the permission: `/counter` is `opd.visits.open` (Desk One, where one person
    does registration, appointment and billing as stages of one session) and `/registration` is
    `patients.register` (a clerk who registers patients and routes them, and holds no drawer).

    A person holding both grants sees both rows, which is correct and is what FD-1's defect was
    NOT: FD-1 put two names on one screen. These are two screens for two staffing shapes, both
    authorised, and `shell-nav.test.tsx` asserts each appears exactly once.
  */
  { to: "/registration", label: "nav.registration", permission: "patients.register", group: "desk" },
  /*
    ═══ "Booking desk", NOT "Appointments" — FOUND BY LOOKING AT THE NAV ═══

    The artboard's header says "Appointments", and on a standalone canvas that was right. In the
    shell it put TWO ROWS READING "Appointments" side by side: this seat and `/opd/appointments`
    below it, which is the supervisor's read-gated browse of anybody's book. A clerk holding both
    grants saw the same word twice and had nothing to choose by.

    That is FD-1's defect exactly — two names a person cannot tell apart, in a list whose whole job
    is to say where things are. The seat is renamed rather than the book because the seat is the one
    with a distinguishing verb: it BOOKS. The screen's own title moved with it, so the nav and the
    heading agree.
  */
  { to: "/appointment", label: "nav.appointment", permission: "opd.appointments.manage", group: "desk" },
  { to: "/merge", label: "nav.merge", permission: "patients.merge", group: "patients" },
  { to: "/approvals", label: "nav.approvals", permission: "approvals.requests.read", group: "admin" },
  { to: "/opd/admin", label: "nav.opdAdmin", permission: "opd.masters.manage", group: "opd" },
  { to: "/opd/appointments", label: "nav.opdAppointments", permission: "opd.appointments.read", group: "opd" },
  { to: "/opd/desk", label: "nav.opdDesk", permission: "opd.visits.open", group: "opd" },
  // FD-5 / owner ruling 2026-09-02 — ONE vitals row, and it is Bay One's. The old `/opd/vitals`
  // screen is deleted and the bay serves the path, exactly as the registration seat took
  // `/counter`: "keep the new design not the old one."
  { to: "/opd/vitals", label: "nav.opdVitals", permission: "opd.vitals.record", group: "opd" },
  /*
    THE SLIP DESK — the seat outside the consultation room. `patients.update` and no new permission
    (owner, 2026-09-14): the same grant that lets a seat record an allergy, held by the front office,
    its supervisor, the vitals bay, lab reception, MRD and the doctor.
  */
  { to: "/opd/slips", label: "nav.slipCapture", permission: "patients.update", group: "opd" },
  { to: "/opd/consult", label: "nav.opdConsult", permission: "opd.consult", group: "opd" },
  { to: "/opd/display", label: "nav.opdDisplay", permission: "opd.display.read", group: "opd" },
  // FD-30 / owner ruling 2026-09-12 — the OPD door: the paper slip, transcribed for the doctor's tap.
  { to: "/opd/scribe", label: "nav.opdScribe", permission: "opd.prescription.draft", group: "opd" },
  /*
    Owner ruling 2026-10-06 — consulted on paper. ONE screen, two readers, so two entries on two
    grants: the doctor's own list (the optional look, and the held lines only they can release) and
    the supervisor's (every doctor's, with "reopen"). The screen decides which list a login gets.
  */
  { to: "/opd/paper-consults", label: "nav.paperConsults", permission: "opd.consult", group: "opd" },
  // Decision 0048 — the doctor's sets and the hospital's starter sets, read in full and signed here.
  { to: "/opd/sets", label: "nav.opdSets", permission: "opd.consult", group: "opd" },
  { to: "/opd/paper-consults", label: "nav.paperConsultsAll", permission: "opd.queue.transfer", group: "opd" },
  { to: "/billing", label: "nav.billing", permission: "billing.invoice.issue", group: "billing" },
  { to: "/billing/dues", label: "nav.billingDues", permission: "billing.invoice.read", group: "billing" },
  { to: "/billing/session", label: "nav.billingSession", permission: "billing.session.own", group: "billing" },
  { to: "/billing/office", label: "nav.billingOffice", permission: "billing.reports.read", group: "billing" },
  // PHARMACY P12 — the leakage triangle, beside the back office that reviews it.
  { to: "/pharmacy/leakage", label: "nav.pharmacyLeakage", permission: "billing.reports.read", group: "billing" },
  // STORES S6a (#1116) — the paying desk, `storesManifest.menu`'s row; the releaser and the owner reach it too. #1154: under
  // Billing, where accounts look — it pays pharmacy and Stores bills from one set of books (ruled 18 Nov).
  { to: "/stores/pay", label: "nav.storesPaying", permission: "materials.bills.manage", group: "billing", anyScope: ["stores.holds.release", "materials.payments.prepare", "materials.payments.record"] },
  { to: "/ops/mode", label: "nav.opsMode", permission: "ops.mode.set", group: "admin" },
  { to: "/ops/downtime-kit", label: "nav.opsDowntimeKit", permission: "ops.downtime.generate", group: "admin" },
  { to: "/admin/users", label: "nav.adminUsers", permission: "auth.users.manage", group: "admin" },
  // #634 — who on the attendance machine's list is which login: the count and the unlinked list for the
  // owner and the Attendance Committee, the suggestions and the hand link for the Users administrator.
  // #1175 — the register for HR & payroll (and the owner, the MS, the committee): day, week, month, year with times.
  { to: "/attendance", label: "nav.attendanceRegister", permission: "attendance.all.read", group: "admin" },
  // #1178 HR-0 — one staff record per person (`hr.staff.read`; acts need `hr.staff.manage`).
  { to: "/hr/staff", label: "nav.hrStaff", permission: "hr.staff.read", group: "admin" },
  // #1181 HR-3 — the mandatory training register (`hr.staff.read`; acts need `hr.staff.manage`).
  { to: "/hr/training", label: "nav.hrTraining", permission: "hr.staff.read", group: "admin" },
  // #1184 HR-6 — the case files: each kind's own holders (a committee member may hold nothing else of HR).
  { to: "/hr/cases", label: "nav.hrCases", permission: "hr.grievance.manage", anyOf: ["hr.posh.manage", "hr.discipline.manage"], group: "admin" },
  // #1185 HR-7 — the occupational health register: the staff health doctor alone (`hr.occhealth.manage`).
  { to: "/hr/occhealth", label: "nav.hrOccHealth", permission: "hr.occhealth.manage", group: "admin" },
  // #1236 HR-9 — the month's overtime and comp off for payroll. The server also asks the role (`hr_head`, `hr_payroll`).
  { to: "/hr/overtime", label: "nav.hrOvertime", permission: "attendance.all.read", group: "admin" },
  { to: "/attendance/links", label: "nav.attendanceLinks", permission: "attendance.all.read", anyOf: ["auth.users.manage"], group: "admin" },
  // MEDICAL CAMPS (#1156) — `campsManifest.menu`'s row: the camp team, the front desk that works the calls, the owner.
  { to: "/camps", label: "nav.camps", permission: "camps.read", group: "desk" },
  /*
   * ═══ #1154 (spec item 1, slice R1) — ONE STORES MENU, FILTERED BY ROLE ═══
   *
   * The board's "Who sees what": each person sees their own jobs, first "what needs me now", setup apart from the
   * daily path, nothing under Admin or Desk. R1 lists only the screens that exist today; Today, Stock, Requests,
   * Receive goods, Counts and the single Buying screen arrive with R2–R4, each slice adding its own row. Every row
   * keeps the grant it had (`nav-parity.test.ts` pairs a manifest path with its permission); no permission is new.
   * Row order is the order a person meets them: the dedup in `ShellChrome` keeps the FIRST row a person may see for
   * a path, so `/stores` reads "Today" to the materials head and the storekeeper (R2) and "My shelf" to a ward.
   */
  // STORES S1 (#1111, decision 0099) — the Stores home, `storesManifest.menu`'s entry; audit fix F2 (#1154): the
  // storekeeper (`materials.stock.issue`) sees it too. #1154 R2: it is Today (one work list) for both.
  { to: "/stores", label: "nav.storesToday", permission: "stores.masters.manage", group: "stores", anyOf: ["materials.stock.issue"] },
  // The HOD's approvals (department scope; the medical superintendent stands in at hospital scope).
  { to: "/stores/approve", label: "nav.storesToApprove", permission: "stores.indents.approve", group: "stores", anyScope: ["stores.indents.approve"] },
  // A ward's or a department's own shelf (`/stores` lists their shelves; the phone shelf is one tap on).
  { to: "/stores", label: "nav.storesMyShelf", permission: "stores.masters.manage", group: "stores", anyScope: ["stores.shelf.read", "stores.shelf.work"] },
  // The night store's keeper and the stores auditor keep their way in to `/stores` (their own links).
  { to: "/stores", label: "nav.storesHome", permission: "stores.masters.manage", group: "stores", anyScope: ["stores.nightstore.issue", "stores.audit.read"] },
  // The porter's one screen.
  { to: "/stores/porter", label: "nav.storesInHands", permission: "stores.carry", group: "stores", anyScope: ["stores.carry"] },
  // STORES S2c (#1119) — the guard's Gate, the only screen a guard has (`storesManifest.menu`'s row).
  { to: "/stores/gate", label: "nav.storesGate", permission: "stores.gatepass.scan", group: "stores" },
  // The storekeeper's pick list (the night store's issuer picks there too). #1154 R5 (D1, coordinator's ruling): the store
  // manager reads Requests before To pick, so this row is not theirs (`notWith`); their To pick is the row after Requests.
  { to: "/stores/pick", label: "nav.storesToPick", permission: "materials.stock.issue", group: "stores", anyScope: ["stores.nightstore.issue"], notWith: ["stores.masters.manage"] },
  // #1154 (R3, spec items 5–6): Requests (the tower's readers: the store manager and the storekeeper), Receive goods (the
  // storekeeper's capture grant; the second person who checks it holds `stores.grn.qc`) and Counts (the manager starts one;
  // the storekeeper's `materials.stock.issue` marks the row for them, as on the home row; a pharmacist counts from the office).
  // The order (R2 + R3 joined): Today, To pick, Requests, Stock, Receive goods, Counts — the manager's is spec item 1's
  // (Today·Requests·Stock·Receive goods·Counts); the storekeeper keeps To pick second (D2) and Requests (coordinator).
  { to: "/stores/requests", label: "nav.storesRequests", permission: "stores.tower.read", group: "stores" },
  // #1154 R5 (D1): the store manager's To pick (the seeded materials head holds `materials.stock.issue`), after Requests.
  { to: "/stores/pick", label: "nav.storesToPick", permission: "materials.stock.issue", group: "stores" },
  // #1154 R2 — Stock: every Stores item, where it is.
  { to: "/stores/stock", label: "nav.storesStock", permission: "stores.masters.manage", group: "stores", anyOf: ["materials.stock.issue"] },
  { to: "/stores/receive-goods", label: "nav.storesReceiveGoods", permission: "materials.grn.capture", group: "stores", anyOf: ["stores.grn.qc"] },
  { to: "/stores/counts", label: "nav.storesCounts", permission: "materials.counts.manage", group: "stores", anyOf: ["materials.stock.issue"] },
  // A department asks for stock (the planner's top-up, S7 #1117) and receives what is arriving (S2b #1112).
  { to: "/stores/topup", label: "nav.storesAskStock", permission: "stores.shelf.work", group: "stores", anyScope: ["stores.shelf.work"] },
  { to: "/stores/receive", label: "nav.storesArriving", permission: "stores.shelf.work", group: "stores", anyScope: ["stores.shelf.work"] },
  // STORES S6a (#1116) — "Service to confirm", the department's phone (a grant AT the department shows the row).
  { to: "/stores/services", label: "nav.storesServices", permission: "stores.ses.confirm", group: "stores", anyScope: ["stores.ses.confirm"] },
  // STORES S5a (#1115) — Buying, `storesManifest.menu`'s row; an HOD (department scope) reaches it too. ONE entry:
  // #1154 (R4) made Buying and the buying desk one screen; `/stores/buying` forwards here.
  {
    to: "/stores/buy", label: "nav.storesBuy", permission: "stores.buying.manage", group: "stores",
    anyScope: ["stores.purchase.request", "stores.indents.approve", "stores.budget.manage", "stores.grn.qc"],
  },
  // STORES S4a (#1114) — the assets desk, `storesManifest.menu`'s row. Biomedical (manage) and accounts (export) reach it too.
  // The phone passport `/stores/asset` is opened by a scan.
  { to: "/stores/assets", label: "nav.storesAssets", permission: "stores.assets.read", group: "stores", anyScope: ["stores.assets.manage", "stores.assets.export"] },
  // STORES S2c (#1119) — the store's gate passes, `storesManifest.menu`'s row.
  { to: "/stores/passes", label: "nav.storesPasses", permission: "stores.gatepass.raise", group: "stores" },
  // STORES S3 (#1113) — the control tower, `storesManifest.menu`'s row. #1154 R2: Today carries its lanes for the materials
  // head and the storekeeper, so the row stays for the tower's other readers (the owner, the superintendent, the duty manager).
  { to: "/stores/tower", label: "nav.storesTower", permission: "stores.tower.read", group: "stores", notWith: ["stores.masters.manage", "materials.stock.issue"] },
  // Setup: item groups, items, stores, shelves, usual stock levels, new items, and Add items in bulk — out of the daily path.
  { to: "/stores/setup", label: "nav.storesSetup", permission: "stores.masters.manage", group: "stores" },
  // GO-LIVE SCREENS — the workflow definitions board: approve (owner, MS) and activate (owner). Matches `workflowManifest.menu`.
  // Decision 0085 invariant 1 — an IPD go-live screen: drawn only while `ipd` is on.
  { to: "/admin/workflows", label: "nav.adminWorkflows", permission: "workflow.definitions.read", group: "admin", module: "ipd" },
  // Decision 0067 — the outside-test list (ECG, echo …), `orderingManifest.menu`'s entry.
  { to: "/ordering/outside-tests", label: "nav.outsideTests", permission: "tariff.services.manage", group: "admin" },
  // PLAN 18a T9 — the entries `radiologyManifest.menu` declares (three since 18-S RS2b), path and permission matching
  // it exactly. `nav-parity.test.ts` compares the two lists rather than trusting this comment.
  // #1087 (IM8) — no worklist, diary or portable row: the worklist's address sends each person to their own
  // list, the diary is a header view of the desk and the portable round one of the rooms (routes below).
  { to: "/radiology/reception", label: "nav.radiologyReception", permission: "radiology.schedule", group: "imaging" },
  // 18-S RS6 — the modality rooms (console, portable round, dose log, rejects, downtime); `radiologyManifest.menu` carries the same pair.
  { to: "/radiology/room", label: "nav.radiologyRoom", permission: "radiology.acquire", group: "imaging" },
  // 18-S RS8a — the reading room; `radiologyManifest.menu` carries the same pair.
  { to: "/radiology/read", label: "nav.radiologyReading", permission: "radiology.reports.write", group: "imaging" },
  // 18-S RS3 — the waiting-hall display: out of the station switch (#1087), kept here for the kiosk role;
  // `radiologyManifest.menu` carries the same pair.
  { to: "/radiology/display", label: "nav.radiologyDisplay", permission: "radiology.display.read", group: "imaging" },
  // 18-S RS9 — the report hand-over desk (release register, film/CD, collector); `radiologyManifest.menu` carries the same pair.
  { to: "/radiology/reports", label: "nav.radiologyReports", permission: "radiology.schedule", group: "imaging" },
  { to: "/radiology/setup", label: "nav.radiologySetup", permission: "radiology.devices.manage", group: "imaging" },
  // 18-S RS5 — the prep & safety bay; `radiologyManifest.menu` carries the same pair.
  { to: "/radiology/prep", label: "nav.radiologyPrep", permission: "radiology.gates.satisfy", group: "imaging" },
  // 18-S RS10 — the Supervisor & HOD station; `radiologyManifest.menu` carries the same pair.
  { to: "/radiology/hod", label: "nav.radiologyHod", permission: "radiology.definitions.manage", group: "imaging" },
  // 18-S RS7 — the sonologist's room; `anyOf` shows it to the in-charge and technologist for its books.
  {
    to: "/radiology/usg", label: "nav.radiologyUsg", permission: "pcpndt.form_f.write", group: "imaging",
    anyOf: ["pcpndt.registrations.read", "pcpndt.form_f.read"],
  },
  // PLAN 18c T1 — the one entry `aerbManifest.menu` declares. It sits under the imaging group
  // because that is where the RSO works, not because radiology owns the register (D1).
  { to: "/radiology/radiation-safety", label: "nav.radiationSafety", permission: "aerb.registers.read", group: "imaging", anyOf: ["aerb.incidents.read"] }, // 18-S RS11: the HOD reads incidents
  // PLAN 07c T9 — the supervisor's named-staff view. Path and permission match `deskManifest.menu`
  // exactly, which `nav-parity.test.ts` enforces rather than trusts. It sits in `admin` rather than
  // `desk`: reading a colleague's figures is supervision, not counter work, and putting it beside
  // the counter would make it look like part of a shift.
  { to: "/staff", label: "nav.staffReports", permission: "staff.reports.read", group: "admin" },
  // E0.1 (decision 0064) — the copilot's health; path and permission match `deskManifest.menu`.
  { to: "/copilot-health", label: "nav.copilotHealth", permission: "copilot.health.read", group: "admin" },
  // #882 / decision 0053 — the CRK formulary: Pharmacology signs; the pharmacy may correct a draft.
  { to: "/crk-formulary", label: "nav.crkFormulary", permission: "formulary.crk.sign", group: "pharmacy", anyOf: ["formulary.manage"] },
  // E0.1 TASK ENGINE (issue #713) — a worker's own tasks and the supervisor's board; paths and permissions match
  // `tasksManifest.menu`. Their own group: service work (cleaning, waste, porters) is neither a desk nor a ward.
  { to: "/tasks", label: "nav.myTasks", permission: "tasks.work", group: "services" },
  { to: "/tasks/board", label: "nav.taskBoard", permission: "tasks.view", group: "services", anyOf: ["tasks.supervise"] },
  // E1.7 BIO-MEDICAL WASTE (issue #724) — the handler's phone, the supervisor's board and the two legal reports; paths
  // and permissions match `bmwManifest.menu`.
  { to: "/bmw/handle", label: "nav.bmwHandle", permission: "bmw.handle", group: "services" },
  { to: "/bmw", label: "nav.bmwBoard", permission: "bmw.view", group: "services", anyOf: ["bmw.manage"] },
  { to: "/bmw/reports", label: "nav.bmwReports", permission: "bmw.manage", group: "services" },
  // E2.4 LINEN (issue #728) — the handler's phone and the supervisor's board; paths and permissions match `linenManifest.menu`.
  { to: "/linen/handle", label: "nav.linenHandle", permission: "linen.handle", group: "services" },
  { to: "/linen", label: "nav.linenBoard", permission: "linen.view", group: "services", anyOf: ["linen.manage"] },
  // LD-1 (#978, decision 0087) — the runner's ward hand-over, the laundry floor and the linen store.
  { to: "/linen/rounds", label: "nav.linenRounds", permission: "linen.handle", group: "services" },
  { to: "/linen/plant", label: "nav.linenPlant", permission: "linen.plant", group: "services", anyOf: ["linen.view", "linen.qc"] },
  { to: "/linen/store", label: "nav.linenStore", permission: "linen.view", group: "services", anyOf: ["linen.manage"] },
  // LD-2 (#979, decisions 0087 and 0092) — the vendor laundry desk (the owner, finance and stores decide there too) and uniforms.
  { to: "/linen/vendor", label: "nav.linenVendor", permission: "linen.vendor", group: "services", anyOf: ["linen.recovery.approve", "linen.bill.approve"] },
  { to: "/linen/uniforms", label: "nav.linenUniforms", permission: "linen.uniform", group: "services" },
  { to: "/housekeeping", label: "nav.housekeeping", permission: "housekeeping.view", group: "services" },
  // HK-1 (#973) — the rota and setup pages; paths and permissions match `housekeepingManifest.menu`.
  { to: "/housekeeping/rota", label: "nav.housekeepingRota", permission: "housekeeping.rota.manage", group: "services" },
  { to: "/housekeeping/setup", label: "nav.housekeepingSetup", permission: "housekeeping.setup.manage", group: "services" },
  // HK-2 (#974) — the department's reports and this shift's inspections; path and permission match the manifest's menu.
  { to: "/housekeeping/reports", label: "nav.housekeepingReports", permission: "housekeeping.view", group: "services" },
  { to: "/maintenance", label: "nav.maintenance", permission: "maintenance.view", group: "services" },
  // E1.6 TRANSPORT (issue #723) — the supervisor's board (`transportManifest.menu`) and the request sheet.
  { to: "/transport", label: "nav.transport", permission: "transport.manage", group: "services" },
  { to: "/transport/request", label: "nav.transportRequest", permission: "transport.request", group: "services", anyOf: ["transport.manage"] },
  // E4.4 DIET (issue #736) — the ward diet sheet, the kitchen board and the dietician's consults; paths and permissions
  // match `dietManifest.menu`.
  { to: "/diet/ward", label: "nav.dietWard", permission: "diet.view", group: "services" },
  { to: "/diet/kitchen", label: "nav.dietKitchen", permission: "diet.kitchen", group: "services" },
  { to: "/diet/consults", label: "nav.dietConsults", permission: "diet.manage", group: "services" },
  // CN-1 CANTEEN (issue #977) — the till, the day close, setup and finance; paths and permissions match `canteenManifest.menu`
  // (the day close rides the till's string).
  { to: "/canteen/till", label: "nav.canteenTill", permission: "canteen.sell", group: "services" },
  { to: "/canteen/close", label: "nav.canteenClose", permission: "canteen.sell", group: "services" },
  { to: "/canteen/setup", label: "nav.canteenSetup", permission: "canteen.manage", group: "services" },
  { to: "/canteen/finance", label: "nav.canteenFinance", permission: "canteen.finance", group: "services" },
  // The OPD day report (owner, 2026-09-19): the hospital's day by department, PDF and CSV.
  { to: "/reports/opd-day", label: "nav.opdDayReport", permission: "opd.reports.read", group: "opd" },
  // 20-U U5a — who is on now, the hospital's unit board. `roster.read` matches `rosterManifest.menu`.
  { to: "/roster/on-now", label: "nav.rosterOnNow", permission: "roster.read", group: "opd" },
  // 20-U U5b — the unit's month. The door is a read (`rosterManifest.menu`); drafting, editing and
  // publishing are acts the server checks at the unit's department.
  { to: "/roster/month", label: "nav.rosterMonth", permission: "roster.read", group: "opd" },
  // 20-U U5c — my duties: a person's own week and "I can't do this" (`rosterManifest.menu`).
  { to: "/roster/my-duties", label: "nav.rosterMyDuties", permission: "roster.read", group: "opd" },
  // 20-U U8 / U8b — the duty-evidence report and the AEBAS to-do list (`rosterManifest.menu`).
  { to: "/roster/evidence", label: "nav.rosterEvidence", permission: "roster.periods.publish", group: "opd" },
  { to: "/roster/aebas", label: "nav.rosterAebas", permission: "roster.periods.publish", group: "opd" },
  // PLAN 09 T3 — the path and the permission match `membershipManifest.menu`'s own entry exactly,
  // which is where the authoritative pairing lives.
  { to: "/counter/instruments", label: "nav.counterInstruments", permission: "membership.instrument.read", group: "desk" },
  // PLAN 09 T5 — the reconcile queue. `membership.reconcile.operate` is in NOT_YET_MODELLED
  // (DD18), so this link is invisible to everybody until the owner grants it — which is the flag
  // flip working as ruled, not an oversight, and T8's runbook names it beside the others.
  { to: "/counter/reconcile", label: "nav.counterReconcile", permission: "membership.reconcile.operate", group: "desk" },
  // PLAN 09 T7 — the receivables desk. `partners.receivable.operate` is in NOT_YET_MODELLED
  // (DD18) and the lane itself is behind RECEIVABLE_COMMISSION_ENABLED, so this link is invisible
  // to everybody until the owner does both — which is the ordered flip working as ruled.
  { to: "/partners/receivables", label: "nav.partnerReceivables", permission: "partners.receivable.operate", group: "billing" },
  // PLAN 09 T8 — the channel P&L. `partners.pnl.read` is in NOT_YET_MODELLED (DD18); this link is
  // invisible to everybody until the owner grants it — the runbook (README.md) names it beside the
  // other flag-flip permissions.
  { to: "/partners/pnl", label: "nav.partnerPnl", permission: "partners.pnl.read", group: "billing" },
  /*
   * ═══ GAP-CLOSURE B3 (2026-09-28) — THE FOURTEEN "STORES" ROWS ARE TWO ═══
   * (2026-10-01: the `stores` group itself is gone; the two sit in `pharmacy`.)
   *
   * The owner-approved Menu artboard folds the stores leaves into the pharmacy office's header menu:
   * formulary, item master, vendors, goods receipt, counts, transfers, sale items, pharmacists, the
   * reorder list, the H1 register, the retail licence, paper dispenses and the office's own Reports
   * door are PAGES of `/pharmacy/office` now (`screens/pharmacy-office/pages.ts`), each shown to the
   * holder of the permission its row here used to require. Their old paths redirect there (below).
   * What stays in the nav is the desk and the office. The history of each removed row — including
   * second-pass F1, which moved the GRN row to `materials.stock.read` — lives on in `pages.ts`'s
   * grants, which carry the same permissions.
   */
  /**
   * PLAN 15 T8 — the mini-OT. Each path and permission matches `otManifest.menu`'s own entry
   * exactly, which is where the authoritative pairing lives and which `nav-parity.test.ts` now
   * enforces rather than trusts.
   *
   * There are THREE links for FOUR screens, and that is not an omission: the cockpit is a route on
   * ONE case (`/ot/cockpit/$caseId`) and there is no such thing as "the cockpit" without a case to
   * open it on. It is reached from the list, which is where a nurse actually is when they need it.
   * `otManifest.menu` declares the same three, so the two tables agree.
   */
  // E1.1 (#718) — the Beds capacity board; path and permission match `ipdManifest.menu`.
  // ER lane 1 (#808) — the ER desk (`emergencyManifest.menu`) and the tracking board.
  { to: "/er/desk", label: "nav.erDesk", permission: "er.arrival.register", group: "desk" },
  { to: "/er/board", label: "nav.erBoard", permission: "er.board.view", group: "wards" },
  // ER lane 2 (#809) — the triage screen (`emergencyManifest.menu`).
  { to: "/er/triage", label: "nav.erTriage", permission: "er.triage", group: "wards" },
  // ER lane 3 (#810) — the ER patient: care in one place (`emergencyManifest.menu`).
  { to: "/er/patient", label: "nav.erPatient", permission: "er.care", group: "wards" },
  { to: "/er/mlc", label: "nav.erMlc", permission: "er.mlc", group: "wards" },
  { to: "/er/bill", label: "nav.erBill", permission: "er.bill", group: "wards" },
  { to: "/er/codes", label: "nav.erCodes", permission: "er.codes", group: "wards" },
  { to: "/er/mci", label: "nav.erMci", permission: "er.mci", group: "wards" },
  // ICU IC-1 (#984) — the ICU's five menu entries; paths and permissions match `icuManifest.menu`.
  { to: "/icu", label: "nav.icuStation", permission: "icu.view", group: "wards" },
  { to: "/icu/my-beds", label: "nav.icuMyBeds", permission: "icu.care", group: "wards" },
  { to: "/icu/requests", label: "nav.icuRequests", permission: "icu.view", group: "wards" },
  { to: "/icu/night", label: "nav.icuNight", permission: "icu.decide", group: "wards" },
  { to: "/icu/incharge", label: "nav.icuIncharge", permission: "icu.manage", group: "wards" },
  { to: "/ipd/beds", label: "nav.ipdBeds", permission: "ipd.beds.view", group: "wards" },
  // E1.2 (#719) — the Admit sheet; path and permission match `ipdManifest.menu`.
  { to: "/ipd/admit", label: "nav.ipdAdmit", permission: "ipd.admit", group: "wards" },
  // E1.3 (#720) — attendant and visitor passes and the guard's scan; paths and permissions match `passesManifest.menu`.
  { to: "/ipd/passes", label: "nav.ipdPasses", permission: "passes.issue", group: "wards" },
  { to: "/passes/scan", label: "nav.passScan", permission: "passes.scan", group: "wards" },
  // E3.1 (#729) — the receiving ward's handover list; path and permission match `ipdManifest.menu`.
  { to: "/ipd/handovers", label: "nav.ipdHandovers", permission: "ipd.transfer.accept", group: "wards" },
  // E2.3 (#727) — the bill desk (exceptions only); path and permission match `ipdManifest.menu`.
  { to: "/ipd/bill-desk", label: "nav.ipdBillDesk", permission: "ipd.billdesk.view", group: "wards" },
  // #604 (decision 0075) — the TPA desk board; path and permission match `ipdManifest.menu`.
  { to: "/ipd/tpa", label: "nav.ipdTpa", permission: "ipd.payer.manage", group: "wards" },
  // E3.2 (#730) — the discharge desk; path and permission match `ipdManifest.menu`.
  { to: "/ipd/discharge", label: "nav.ipdDischarge", permission: "ipd.discharge.view", group: "wards" },
  // E3.3 (#731) — the ward desk's family callback requests; path and permission match `ipdManifest.menu`.
  { to: "/ipd/family-callbacks", label: "nav.ipdFamilyCalls", permission: "ipd.family.issue", group: "wards" },
  // E4.1 (#733) — the ward nurse station (board C) and my shift on the phone (board D1); paths and permissions match
  // `ipdManifest.menu`.
  { to: "/ipd/ward", label: "nav.ipdWard", permission: "ipd.nursing.view", group: "wards" },
  { to: "/ipd/my-shift", label: "nav.ipdMyShift", permission: "ipd.vitals.record", group: "wards" },
  // WM-1 (#982) — the in-charge's shift assignment and cockpit; paths and permissions match `ipdManifest.menu`.
  { to: "/ipd/ward/assign", label: "nav.ipdWardAssign", permission: "ipd.nursing.assign", group: "wards" },
  { to: "/ipd/ward/cockpit", label: "nav.ipdWardCockpit", permission: "ipd.nursing.assign", group: "wards" },
  { to: "/ipd/ward/safety", label: "nav.ipdWardSafety", permission: "ipd.nursing.assign", group: "wards" },
  // E4.2 (#734) — the doctor's inpatient rounds; path and permission match `ipdManifest.menu`.
  { to: "/ipd/rounds", label: "nav.ipdRounds", permission: "ipd.round.sign", group: "wards" },
  // E4.3 (#735) — the ward MAR chart and the inpatient pharmacy desk; paths and permissions match `ipdManifest.menu`.
  { to: "/ipd/mar", label: "nav.ipdMar", permission: "ipd.emar.view", group: "wards" },
  { to: "/ipd/pharmacy", label: "nav.ipdPharmacy", permission: "ipd.emar.verify", group: "wards" },
  // 2026-10-14 — the ward narcotic register (NDPS / NABH): balance, the shift count, exceptions; matches `ipdManifest.menu`.
  { to: "/ipd/narcotics", label: "nav.ipdNarcotics", permission: "ipd.emar.view", group: "wards" },
  { to: "/ot/list", label: "nav.otList", permission: "ot.cases.read", group: "theatre" },
  { to: "/ot/book", label: "nav.otBook", permission: "ot.cases.book", group: "theatre" },
  { to: "/ot/recovery", label: "nav.otRecovery", permission: "ot.recovery.operate", group: "theatre" },
  /**
   * PLAN 17b T8 — THE LABORATORY'S FOUR. Each permission is the one `labManifest.menu` declares,
   * and `nav-parity.test.ts` compares the two lists precisely so this copy cannot drift: the desk
   * on `lab.desk.operate`, collection on `lab.collection.operate`, the bench on
   * `lab.accession.operate`, and verify-and-report on `lab.results.verify`.
   *
   * **`lab.results.verify` and not `lab.reports.publish` on the last one**, and the manifest is the
   * authority: the pathologist's queue is the screen's reason to exist, and a counter clerk who
   * holds `reports.print` reaches the report through the desk rather than through a signing screen
   * they may not act on.
   */
  { to: "/lab/desk", label: "nav.labDesk", permission: "lab.desk.operate", group: "lab", labMode: "full" },
  { to: "/lab/collection", label: "nav.labCollection", permission: "lab.collection.operate", group: "lab", labMode: "full" },
  { to: "/lab/bench", label: "nav.labBench", permission: "lab.accession.operate", group: "lab", labMode: "full" },
  { to: "/lab/verify", label: "nav.labVerify", permission: "lab.results.verify", group: "lab", labMode: "full" },
  /** PLAN 17c T5 — the fifth lab seat, the report centre, on the counter's own permission. */
  { to: "/lab/reports", label: "nav.labReports", permission: "lab.reports.print", group: "lab", labMode: "full" },
  { to: "/lab/quick", label: "nav.labQuick", permission: "lab.results.enter", group: "lab", anyOf: ["lab.desk.operate"], labMode: "never" },
  // OWNER 2026-10-11 — the quick chain, the lab's everyday path: counter → collect → bench → reports.
  { to: "/lab/counter", label: "nav.labCounter", permission: "lab.desk.operate", group: "lab", labMode: "quick" },
  { to: "/lab/qcollect", label: "nav.labQCollect", permission: "lab.worklist.read", group: "lab", labMode: "quick" },
  { to: "/lab/qbench", label: "nav.labQBench", permission: "lab.results.enter", group: "lab", labMode: "quick" },
  { to: "/lab/qreports", label: "nav.labQReports", permission: "lab.reports.print", group: "lab", labMode: "quick" },
  /**
   * Owner 2026-10-13 (#768, #777) — Hospital numbers: the lab's, imaging's and the pharmacy's counts and times,
   * read-only; a tab per grant. `permission` is `labManifest.menu`'s pairing; `anyOf` shows it to a holder
   * of either other tab's grant. `/lab/metrics` forwards here.
   */
  { to: "/reports/numbers", label: "nav.hospitalNumbers", permission: "lab.metrics.read", group: "admin", anyOf: ["radiology.metrics.read", "pharmacy.metrics.read"] },
  // PHASE PD — the pharmacy desk: one ticket in hand, one screen. PARITY P1 retired `/pharmacy/counter` into it.
  { to: "/pharmacy/desk", label: "nav.pharmacyDesk", permission: "pharmacy.dispense.read", group: "pharmacy" },
  // Spec #1068 — the waiting-area pickup board, for the kiosk `display` account (as the OPD and imaging boards are).
  { to: "/pharmacy/display", label: "nav.pharmacyDisplay", permission: "pharmacy.display.read", group: "pharmacy" },
  /*
   * PARITY P2 → GAP-CLOSURE B3 — the back office, and since B3 the one door to every stores screen.
   * `permission` is still `pharmacyManifest.menu`'s pairing; `anyOf` is every grant that shows the
   * person a side or an entry of the office (`OFFICE_GRANTS`), so a pharmacist whose only reach is the
   * H1 register, or the owner and billing office who hold only reports, still find it.
   */
  { to: "/pharmacy/office", label: "nav.pharmacyOffice", permission: "materials.po.raise", group: "pharmacy", anyOf: OFFICE_GRANTS },
  // PHARMACY P19 — the walk-in retail counter. Its licence is a page of the office's Law side (B3).
  { to: "/pharmacy/retail", label: "nav.pharmacyRetail", permission: "pharmacy.retail.sell", group: "pharmacy" },
];

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * `fullViewport` — A ROUTE SAYS IT OWNS THE SCREEN, AND THE SHELL BELIEVES IT
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * FOUND BY LOOKING, NOT BY TESTING, 2026-09-03. Desk One's `.d1` is `position: fixed; inset: 0;
 * z-index: 40` with an opaque background, and the application shell was still being RENDERED
 * underneath it — header, sixteen nav links, the bell, language, theme and log out, all in normal
 * flow at the top of the document and all covered by an opaque layer. `elementFromPoint()` at the
 * "Counter" link's own centre returned the desk's cash-float pill.
 *
 * Covered is not gone. The measured consequences:
 *
 *   · A clerk who Tabs off the desk walks into eight links they cannot see, with the focus ring
 *     drawn UNDER the opaque layer, so focus simply vanishes. There is no visible way back.
 *   · A screen reader announces a `banner` and a `navigation` landmark on a screen whose entire
 *     design is that it has no navigation — the desk IS the application while it is mounted.
 *   · Those hidden links still advertised `Counter`, `Appointments` and `OPD desk`: the three-screen
 *     front desk FD-9 deleted. The nav was offering doors that no longer exist.
 *
 * The fix is declarative rather than a pathname list in `Shell`, because a list drifts the moment
 * somebody adds a second full-viewport screen and does not think to update it. The ROUTE says it
 * owns the viewport and the shell reads that off the active matches — the two cannot disagree.
 *
 * Note this suppresses the chrome, it does not hide it: the header, `ModeBanner`, `PatientStrip`
 * and `ShortcutLegend` are not in the DOM at all on such a route. Nothing a person could previously
 * SEE is lost, because all four were already behind an opaque layer.
 */
declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    /** The screen renders its own full-viewport chrome; the shell must render none of its own. */
    fullViewport?: boolean;
  }
}

/**
 * The chrome, as its own component — because it calls `usePalette()` and `Shell` is the component
 * that RENDERS `PaletteProvider`. A hook cannot read a context its own caller provides.
 */
function ShellChrome(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const { username, can, logout, permissions, moduleOn } = useAuth();
  const navigate = useNavigate();
  const palette = usePalette();
  const searchKey = useSearchKeycap();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  /*
   * PLAN 07c T7 — the dark theme, applied on mount as well as on click, because the class lives on
   * `<html>` and a full page load starts without it: without this a person who chose dark would get
   * one white flash of the whole application on every reload.
   */
  const [theme, setThemeState] = useState(storedTheme);
  useEffect(() => { applyTheme(theme); }, [theme]);
  /*
   * SHELL-UX — BELOW 1100 px THE PLACES FOLD INTO ONE "Menu" BUTTON (owner's counter-screen rule,
   * 2026-09-25). The audit rendered the wrapped nav at 390 px as three to five rows, 105–201 px past
   * the phone's edge for anybody holding many grants, and every screen scrolled sideways with it. The
   * CSS hides the row and shows the button; this state opens it. Any navigation closes it, so the
   * list never sits over the screen the person just asked for.
   */
  const [menuOpen, setMenuOpen] = useState(false);
  /* The one folded group whose places are showing (`NAV_FOLD_AT`); a navigation or a click elsewhere closes it. */
  const [openGroup, setOpenGroup] = useState<NavGroup | null>(null);
  useEffect(() => { setMenuOpen(false); setOpenGroup(null); }, [pathname]);
  useEffect(() => {
    if (openGroup === null) return;
    const close = (e: MouseEvent): void => {
      if (!(e.target instanceof Element) || e.target.closest("#shell-nav") === null) setOpenGroup(null);
    };
    document.addEventListener("mousedown", close);
    return () => { document.removeEventListener("mousedown", close); };
  }, [openGroup]);
  const labModeNow = useLabMode();
  const show = (e: NavEntry): boolean =>
    navVisible(e, can, (p) => heldAnywhere(permissions, p)) && shownInMode(e.labMode, labModeNow) && (e.module === undefined || moduleOn(e.module));
  const folded = NAV.filter(show).length > NAV_FOLD_AT;
  /* The clock ticks in IST — a hospital clock in the browser's zone is a clock nobody can act on. */
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 20_000);
    return () => clearInterval(id);
  }, []);

  /*
  ═══ FD-11 — THE CHROME, REBUILT. Owner: "the current topbar with menu is taken from the
  oldest design. It's looking pathetic." ═══

  It was the last surface in the application still on the scaffolded shadcn defaults, while
  every screen underneath it had moved to paper and pine — so a clerk was looking at two
  products stacked on each other. This is the artboard's identity row, plus the one thing an
  artboard does not have to carry: navigation to twenty-odd permissioned screens.

  Row one is WHO and the tools that are not places. Row two is the places.

  */
  return (
    <header className={menuOpen ? "shell no-print menu-open" : "shell no-print"}>
      <div className="top">
        {/*
          PLAN 07c T4 — THE TITLE IS THE WAY HOME. `/` carries no permission and belongs to no
          module, so it cannot live in `NAV` (every row there is a `path`+`permission` pair that
          `nav-parity.test.ts` compares against a module manifest). The universal affordance for
          "take me to the front page" is the product name in the corner, and it is now that.
        */}
        <Link to="/" className="brand" style={{ display: "flex", alignItems: "center", gap: 9 }}>
          <span className="mark" />
          {t("app.title")}
        </Link>
        {username === null ? null : (
          <>
            <span className="sep">|</span>
            <span className="who">{username}</span>
          </>
        )}
        <button
          type="button"
          className="menu-btn"
          aria-expanded={menuOpen}
          aria-controls="shell-nav"
          onClick={() => { setMenuOpen((open) => !open); }}
        >
          {t("app.menu")}
        </button>
        <div className="right">
          <span className="mo clock">{istDateLabel(new Date(), i18n.language.startsWith("hi") ? "hi-IN" : "en-IN")} · {istClock()} IST</span>
          {/*
            The search button the owner ruled stays in the header. It never advertises Ctrl+K: Chrome
            answers Ctrl+K with its own address bar first, which FD-9 measured. Its keycap is F8 where the
            screen binds F8 to the search and `/` everywhere else (#1168, `useSearchKeycap`).
          */}
          {/*
            On a phone the sentence and the keycap are not drawn — the icon is the button, and it
            opens the same full-width search (`shell.css`, the 700 px block). The name stays.
          */}
          <button type="button" className="find" aria-label={t("app.search")} onClick={() => { palette.open(); }}>
            <svg className="ico" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
              <circle cx="7.6" cy="7.6" r="5.1" fill="none" stroke="currentColor" strokeWidth="1.7" />
              <path d="M11.6 11.6 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
            </svg>
            <span>{t("app.search")}</span>
            <span className="kb" data-testid="header-search-key">{searchKey}</span>
          </button>
          <AlertsBell />
          <button type="button" className="util" onClick={() => switchLanguage(i18next.language === "hi" ? "en" : "hi")}>
            {t("app.language")}
          </button>
          <button
            type="button"
            className="util"
            aria-label={t("app.theme")}
            onClick={() => {
              const next = theme === "dark" ? "light" : "dark";
              setTheme(next);
              setThemeState(next);
            }}
          >
            {theme === "dark" ? t("app.themeLight") : t("app.themeDark")}
          </button>
          <button type="button" className="util" data-testid="shell-printing" onClick={openPrintingPanel}>
            {t("printHere.status.settings")}
          </button>
          {/* #1182 HR-4 — the person's own HR record, for anyone signed in. */}
          <Link to="/me/hr" className="util" data-testid="shell-my-hr" style={{ textDecoration: "none" }}>{t("myHr.menu")}</Link>
          <button type="button" className="util" onClick={() => { void logout().then(() => navigate({ to: "/login" })); }}>
            {t("app.logout")}
          </button>
        </div>
      </div>

      {/*
        PLAN 11g / DD1 — `<Link>`, NOT `<a href>`. A raw anchor is a full browser page load; the
        `/api/*` split is what fixed the dead links, and `<Link>` is the UX half. Delete every
        one of these and the parity test that guards D1 still passes; restore the old edge
        matcher and it fails. The two are deliberately independent.
      */}
      <nav
        id="shell-nav"
        className={menuOpen ? "nav open" : "nav"}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || (!menuOpen && openGroup === null)) return;
          e.stopPropagation();
          setMenuOpen(false);
          setOpenGroup(null);
        }}
      >
        {NAV_GROUPS.map((group) => {
          /* One link per screen: a path listed under two grants (paper consultations) shows once to a login holding both. */
          const entries = NAV.filter((e) => e.group === group && show(e))
            .filter((e, i, all) => all.findIndex((x) => x.to === e.to) === i);
          if (entries.length === 0) return null;
          /* A group of one is a place, not a list: it stays a link even when the bar folds. */
          const fold = folded && entries.length > 1;
          const here = entries.find((e) => e.to === pathname);
          return (
            <span key={group} className={fold ? (openGroup === group ? "grp fold open" : "grp fold") : folded ? "grp solo" : "grp"}>
              {fold ? (
                <button
                  type="button"
                  className={here === undefined ? "tag" : "tag here"}
                  aria-expanded={openGroup === group}
                  aria-controls={`shell-nav-${group}`}
                  onClick={() => { setOpenGroup((g) => (g === group ? null : group)); }}
                >
                  {t(`nav.group.${group}`)}
                  {here === undefined ? null : <span className="at">{t(here.label)}</span>}
                </button>
              ) : (
                <span className="tag">{t(`nav.group.${group}`)}</span>
              )}
              <span className="items" id={`shell-nav-${group}`}>
                {entries.map((entry) => (
                  <Link
                    key={entry.to}
                    to={entry.to}
                    className={pathname === entry.to ? "here" : undefined}
                  >
                    {t(entry.label)}
                  </Link>
                ))}
              </span>
            </span>
          );
        })}
        {NAV.every((entry) => !show(entry)) ? (
          /*
           * PLAN 11h T6 — AN EMPTY NAV IS A SENTENCE, NOT A BLANK BAR. A person whose role holds
           * none of these was shown sixteen links and refused by every one. Showing nothing at
           * all would be correct and unusable — they would report "the app is broken" rather
           * than "my account has no access", and those go to different people.
           */
          <span className="none">{t("nav.noneAvailable")}</span>
        ) : null}
      </nav>
    </header>
  );
}

/*
 * `Shell` is now the LAYOUT and nothing else: the providers, the chrome, the outlet, the legend.
 * Everything that needs a hook — the palette, the clock, the theme toggle, who is signed in — moved
 * into `ShellChrome`, which is the component that can actually read the contexts this one provides.
 */
function Shell(): React.ReactElement {
  /*
    Read off the ACTIVE MATCHES rather than the pathname, so a child route of a full-viewport screen
    inherits the answer without anybody remembering to add it. `/counter/figures` is deliberately
    NOT one — it is an ordinary screen and wants the ordinary chrome.
  */
  const fullViewport = useRouterState({
    select: (s) => s.matches.some((m) => m.staticData.fullViewport === true),
  });
  const { can } = useAuth();
  /* The strip stands down on the profile of the patient it names (see `PatientStrip`). */
  const pathname = useRouterState({ select: (st) => st.location.pathname });

  /*
    The chrome is built inside the ternary and not above it, so a route that owns the viewport never
    even walks `NAV` to decide which links a person may see.
  */
  const body = fullViewport ? <Outlet /> : (
      <div className="flex min-h-screen flex-col">
      <ShellChrome />
        <ModeBanner />
        {/* "Add your Aadhaar" (owner 2026-10-09): drawn only while the server says this person owes one. */}
        <AadhaarSticker />
        {/*
          PLAN 07b T1 — the patient in hand, directly under the chrome and above every screen, so a
          clerk never has to find the same person twice. It renders nothing when nobody is in hand.
        */}
        <PatientStrip path={pathname} />
        <div className="flex-1">
          <Outlet />
        </div>
        <ShortcutLegend can={can} path={pathname} />
      </div>
  );

  /*
    The providers wrap BOTH branches and are never conditional. Desk One is still a child of
    `authedRoute` for exactly this reason: it keeps the token guard, the query client, the patient
    in hand, the command palette and the global keyboard chords. What it stops inheriting is the
    visual chrome.
  */
  return (
    <PatientInHandProvider>
      <PaletteProvider>
      <KeyboardProvider>
      {body}
      </KeyboardProvider>
    </PaletteProvider>
    </PatientInHandProvider>
  );
}

/* The printing panel is this BROWSER's setting, so it is mounted once, above every screen (Desk One has no shell). */
const rootRoute = createRootRoute({ component: () => <><Outlet /><PrintingPanelHost /><CopilotNoticeHost /></> });

const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: "/login", component: LoginScreen });

/**
 * E3.3 (#731) — THE FAMILY PAGE, A SIBLING OF `/login` AND NOT A CHILD OF THE SHELL: the registered attendant opens it on
 * their own phone with no staff session (`authedRoute` would bounce them to /login). The token in the FRAGMENT (`#…`, never
 * sent to a server, review #764) and the OTP
 * session cookie are its only credentials; the API checks both on every call.
 */
const familyRoute = createRoute({ getParentRoute: () => rootRoute, path: "/family", component: () => <FamilyPage /> });

/** CN-1 (#977) — the bed's canteen QR page, public like the family page: the bed token in the fragment is its credential. */
const canteenBedRoute = createRoute({ getParentRoute: () => rootRoute, path: "/canteen/bed", component: () => <CanteenBed /> });

/**
 * HK-1 (#973) — THE DOOR PAGE, a sibling of `/family`: anyone who scans a door QR opens it on their own phone with no
 * session. The token rides the fragment (never sent to a server or kept in a log); the request carries it in its body.
 */
const doorRoute = createRoute({ getParentRoute: () => rootRoute, path: "/door", component: () => <DoorRequest /> });

/**
 * PLAN 11e T6 / D6 — `/change-password` IS A SIBLING OF `/login`, NOT A CHILD OF THE SHELL.
 *
 * A person in the forced-change state (11e D1) is refused 403 on every route except this one and
 * logout, so rendering the authed layout around them would fire the alerts bell and the mode
 * banner into a wall of refusals and put a nav bar in front of somebody who cannot use any of it.
 * It still requires a TOKEN — the change travels on the session the login issued — which is why it
 * carries its own `beforeLoad` rather than inheriting `authedRoute`'s.
 */
const changePasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/change-password",
  beforeLoad: () => {
    if (getToken() === null) throw redirect({ to: "/login" });
  },
  component: ChangePassword,
});

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "authed",
  beforeLoad: () => {
    if (getToken() === null) throw redirect({ to: "/login" });
  },
  component: Shell,
});

/**
 * PLAN 07c T4 — `/` IS A HOME NOW, AND THE REDIRECT THAT MADE IT SOMEBODY ELSE'S SCREEN IS GONE.
 *
 * This route used to be `throw redirect({ to: "/registration" })`, unconditionally, for every
 * authenticated user. A doctor, a cashier, a storekeeper and the administrator all landed on the
 * patient REGISTRATION desk; role changed only which navigation links were hidden. It is the
 * headline defect of this plan series — the application had no front door, only somebody's
 * workbench with everyone else's name on the label.
 *
 * `Desk` renders the union of the cards the caller's PERMISSIONS unlock (DD1), so the person who
 * used to be redirected here correctly sees the registration counter's cards, and everybody else
 * stops seeing them.
 */
const indexRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/",
  // DD-0 (#626, owner R5 2026-09-18) — a doctor of a unit lands on the Tower once per browser
  // session; everybody else (and the doctor's next visit to `/`) gets the Desk, unchanged.
  // #1154 D2 — a storekeeper (or materials head) with only Stores grants lands on Today, once per session.
  component: function HomeScreen() { return <StoresLanding><DoctorLanding><Desk /></DoctorLanding></StoresLanding>; },
});

/**
 * DD-0 (#626) — the Doctor Desk: the Tower (`Tower.dc.html`) and AI Briefs (`AiBriefs.dc.html`),
 * both inside the Doctor Desk frame, which owns the viewport.
 */
const doctorDeskRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/doctor-desk",
  staticData: { fullViewport: true },
  component: DoctorDeskTower,
});
/** DD-0.8 (#890) — the OPD desk (`OpdDesk.dc.html`): my line, the NEXT card, pace, waiting on me. */
const doctorDeskOpdRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/doctor-desk/opd",
  staticData: { fullViewport: true },
  component: DoctorDeskOpd,
});
/** DD-1.2 — the Unit board (`UnitBoard.dc.html`). */
const doctorDeskUnitRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/doctor-desk/unit", staticData: { fullViewport: true }, component: DoctorDeskUnit,
});
/** DD-1.5 — the SR phone "Now" (`Main.dc.html`), a web view. */
const doctorDeskNowRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/doctor-desk/now", staticData: { fullViewport: true }, component: DoctorDeskNow,
});
/** DD-1.4 — the Professor phone (`Professor.dc.html`), a web view. */
const doctorDeskProfessorRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/doctor-desk/professor", staticData: { fullViewport: true }, component: DoctorDeskProfessor,
});
/** DD-1.7 — my work ratings and my PG logbook. */
const doctorDeskRatingsRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/doctor-desk/ratings", staticData: { fullViewport: true }, component: DoctorDeskRatings,
});
/** DD-report v0 — the 08:00 unit report. */
const doctorDeskReportRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/doctor-desk/report", staticData: { fullViewport: true }, component: DoctorDeskReport,
});
/** #962 — the ward, part 1: Beds (`Beds.dc.html`) and Round (`Round.dc.html`), phone web views; dark while IPD is off. */
const doctorDeskBedsRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/doctor-desk/beds", staticData: { fullViewport: true }, component: DoctorDeskBeds,
});
const doctorDeskRoundRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/doctor-desk/round/$admissionId", staticData: { fullViewport: true }, component: DoctorDeskRound,
});
const doctorDeskBriefsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/doctor-desk/briefs",
  staticData: { fullViewport: true },
  component: DoctorDeskBriefs,
});

/**
 * PLAN 07c T2/T3/T5 — the person's own day: read it, print it, export it. There is no `userId` in
 * this path and none in the route it reads (`GET /me/report`), which is DD4's self-scoping as a
 * property of the URL space rather than as a check somebody can forget.
 */
const myDayRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/my-day",
  component: MyDay,
});

/**
 * PLAN 07c T9 / DD14 — the supervisor's view of a named staff member. It is `/staff` and NOT
 * `/staff/:userId`: the subject is picked on the screen and never appears in a URL, which keeps a
 * staff member's id out of browser history, out of a shared terminal's address bar and out of the
 * access log next to the reason somebody typed.
 */
const staffReportsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/staff",
  component: StaffReports,
});

/**
 * E1.1 (#718) — the Beds capacity board (spec §4.9 A). A command board: it owns the viewport (16:9, no page
 * scroll) and draws its own header. `?wall=1` is the wall display — the server sends initials, never names.
 */
/**
 * ER lane 1 (#808) — the ER desk (spec SPEC-emergency §5 C): arrival in three taps, the band, pre-alerts, brought dead,
 * identity. It owns the viewport (desk and phone).
 */
const erDeskRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/er/desk",
  staticData: { fullViewport: true },
  component: ErDesk,
});

/** ER lane 2 (#809) — triage (spec §5 B): the queue, or one patient with `?episode=<id>`. Tablet or phone. */
const erTriageRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/er/triage",
  staticData: { fullViewport: true },
  validateSearch: (search: Record<string, unknown>): { episode?: string } => ({
    episode: typeof search.episode === "string" && search.episode !== "" ? search.episode : undefined,
  }),
  component: ErTriage,
});

/** ER lane 3 (#810) — the ER patient (spec §5 D): one patient's care, `?episode=<id>`. Phone or tablet. */
const erPatientRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/er/patient",
  staticData: { fullViewport: true },
  validateSearch: (search: Record<string, unknown>): { episode?: string } => ({
    episode: typeof search.episode === "string" && search.episode !== "" ? search.episode : undefined,
  }),
  component: ErPatient,
});

/** ER lane 4 (#811) — the MLC desk (spec §5 E): owed intimations and countersigns with clocks; `?mlc=<id>` opens a case. */
const erMlcRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/er/mlc",
  staticData: { fullViewport: true },
  validateSearch: (search: Record<string, unknown>): { mlc?: string } => ({
    mlc: typeof search.mlc === "string" && search.mlc !== "" ? search.mlc : undefined,
  }),
  component: ErMlc,
});

/** ER lane 6 (#813) — the ER bill desk (money: desk and billing roles only); `?episode=<id>` opens a bill. */
const erBillRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/er/bill",
  staticData: { fullViewport: true },
  validateSearch: (search: Record<string, unknown>): { episode?: string } => ({
    episode: typeof search.episode === "string" && search.episode !== "" ? search.episode : undefined,
  }),
  component: ErBillScreen,
});

/** ER lane 7 (#814) — the resus scribe (spec §5 F, tablet landscape); `?code=<id>` opens a code. */
const erCodesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/er/codes",
  staticData: { fullViewport: true },
  validateSearch: (search: Record<string, unknown>): { code?: string } => ({
    code: typeof search.code === "string" && search.code !== "" ? search.code : undefined,
  }),
  component: ErCodesScreen,
});

/** ER lane 8 (#815) — the MCI board (Code Yellow, spec §5 G): counts by tag, packs, surge bays, the head count. */
/** ICU IC-1 (#984) — the halls, each hall's central station (dark), one bed, its hourly chart, the phones and the desks. */
const icuHallsRoute = createRoute({ getParentRoute: () => authedRoute, path: "/icu", component: IcuHalls });
const icuStationRoute = createRoute({ getParentRoute: () => authedRoute, path: "/icu/station/$hallId", staticData: { fullViewport: true }, component: IcuStation });
const icuBedRoute = createRoute({ getParentRoute: () => authedRoute, path: "/icu/bed/$admissionId", staticData: { fullViewport: true }, component: IcuBed });
const icuChartRoute = createRoute({ getParentRoute: () => authedRoute, path: "/icu/chart/$admissionId", component: IcuChart });
const icuMyBedsRoute = createRoute({ getParentRoute: () => authedRoute, path: "/icu/my-beds", component: IcuMyBeds });
const icuNightRoute = createRoute({ getParentRoute: () => authedRoute, path: "/icu/night", component: IcuNight });
const icuRequestsRoute = createRoute({ getParentRoute: () => authedRoute, path: "/icu/requests", component: IcuRequests });
const icuInchargeRoute = createRoute({ getParentRoute: () => authedRoute, path: "/icu/incharge", component: IcuIncharge });

const erMciRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/er/mci",
  staticData: { fullViewport: true },
  component: ErMciScreen,
});

/** ER lane 1 (#808) — the tracking board (spec §5 A): 16:9, no page scroll; `?wall=1` is the wall screen (no names). */
const erBoardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/er/board",
  staticData: { fullViewport: true },
  // ER lane 9 (#816): `?waiting=1` is the waiting-area display (its own permission, `er.board.waiting`).
  validateSearch: (search: Record<string, unknown>): { wall?: string; waiting?: string } => ({
    wall: search.wall === "1" || search.wall === 1 || search.wall === true ? "1" : undefined,
    waiting: search.waiting === "1" || search.waiting === 1 || search.waiting === true ? "1" : undefined,
  }),
  component: ErBoardScreen,
});

const ipdBedsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/beds",
  staticData: { fullViewport: true },
  validateSearch: (search: Record<string, unknown>): { wall?: string } => ({
    wall: search.wall === "1" || search.wall === 1 || search.wall === true ? "1" : undefined,
  }),
  component: IpdBeds,
});

/** E1.2 (#719) — Admit, one flowing sheet (spec §4.9 B). `?admission=<id>` opens a request (the Beds board links it). */
const ipdAdmitRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/admit",
  validateSearch: (search: Record<string, unknown>): { admission?: string } => ({
    admission: typeof search.admission === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(search.admission) ? search.admission : undefined,
  }),
  component: IpdAdmit,
});

/** E1.3 (#720) — passes at the admission desk; `?admission=<id>` opens one admission (the Admit sheet links it). */
const ipdPassesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/passes",
  validateSearch: (search: Record<string, unknown>): { admission?: string } => ({
    admission: typeof search.admission === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(search.admission) ? search.admission : undefined,
  }),
  component: IpdPasses,
});

/** E1.3 (#720) — the guard's scan at a ward door (390 px first). */
const passesScanRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/passes/scan",
  component: PassesScan,
});

/**
 * E2.1 (#725) — the interim bill of one admission (spec §4.3, §4.9 H). No nav entry: it opens from an admission. The
 * server serves it under `ipd.bill.view` only (billing and front office; never a doctor, decision 0058).
 */
const ipdBillRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/admissions/$admissionId/bill",
  component: IpdBill,
});

/** E3.1 (#729) — "Waiting for you": handovers the receiving nurse accepts (spec §4.4). Phone-usable at 390 px. */
const ipdHandoversRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/handovers",
  component: IpdHandovers,
});

/**
 * E4.1 (#733) — the ward nurse station (spec §4.9 C). A 16:9 command board: it owns the viewport and draws its own
 * header. `?ward=<id>` picks the ward, `?admission=<id>` opens a patient's nursing chart.
 */
const ipdWardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/ward",
  staticData: { fullViewport: true },
  validateSearch: (search: Record<string, unknown>): { ward?: string; admission?: string } => ({
    ward: typeof search.ward === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(search.ward) ? search.ward : undefined,
    admission: typeof search.admission === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(search.admission) ? search.admission : undefined,
  }),
  component: IpdWard,
});

/** WM-1 (#982, decision 0089) — the ward in-charge's desk: shift assignment and the cockpit (1440). `?ward=` opens a ward. */
const wardSearch = (search: Record<string, unknown>): { ward?: string } => ({
  ward: typeof search.ward === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(search.ward) ? search.ward : undefined,
});
const ipdWardAssignRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/ward/assign",
  validateSearch: wardSearch,
  component: function IpdWardAssignPage() { const { ward } = ipdWardAssignRoute.useSearch(); return <IpdWardAssign key={ward ?? "none"} {...(ward === undefined ? {} : { ward })} />; },
});
const ipdWardCockpitRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/ward/cockpit",
  validateSearch: wardSearch,
  component: function IpdWardCockpitPage() { const { ward } = ipdWardCockpitRoute.useSearch(); return <IpdWardCockpit key={ward ?? "none"} {...(ward === undefined ? {} : { ward })} />; },
});
/** WM-2 (#983) — the in-charge's ward safety, crash cart, stock and quality screen (1440). */
const ipdWardSafetyRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/ward/safety",
  validateSearch: wardSearch,
  component: function IpdWardSafetyPage() { const { ward } = ipdWardSafetyRoute.useSearch(); return <IpdWardSafetyScreen key={ward ?? "none"} {...(ward === undefined ? {} : { ward })} />; },
});

/** E4.1 (#733) — my shift on the nurse's phone (spec §4.9 D1), 390 px first. */
const ipdMyShiftRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/my-shift",
  component: IpdMyShift,
});

/**
 * E2.3 (#727) — the bill desk (spec §4.3 deposit ladder, §4.9 H): exceptions only, each row opens the interim bill.
 * Served under `ipd.billdesk.view` (billing, front-office supervisor, duty manager, owner; never a doctor, decision 0058).
 */
const ipdBillDeskRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/bill-desk",
  component: IpdBillDesk,
});
// #604 (decision 0075) — the TPA desk board; path and permission match `ipdManifest.menu`.
const ipdTpaRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/tpa",
  component: IpdTpa,
});

/**
 * E3.2 (#730) — the discharge desk (spec §4.7, §4.9 F): the cascade's admissions, one admission's steps with clocks and
 * blockers, the final bill and the gate pass prints. `?admission=<id>` opens one admission.
 */
const ipdDischargeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/discharge",
  validateSearch: (search: Record<string, unknown>): { admission?: string } => ({
    admission: typeof search.admission === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(search.admission) ? search.admission : undefined,
  }),
  component: IpdDischarge,
});

/** E3.3 (#731) — the ward desk's family callbacks (`ipd.family.issue`). Phone-usable at 390 px. */
const ipdFamilyCallbacksRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/family-callbacks",
  component: IpdFamilyCallbacks,
});

/** E4.2 (#734) — the doctor's rounds list and a patient's round page (`ipd.round.sign`). 16:9 desktop and 390 px. */
const ipdRoundsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/rounds",
  component: IpdRounds,
});
const ipdRoundPatientRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/rounds/$admissionId",
  component: IpdRoundPatientRoute,
});

/** E4.3 (#735) — the ward MAR chart (`ipd.emar.view`, 16:9) and the inpatient pharmacy desk (`ipd.emar.verify`, desktop). */
const ipdMarRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/mar",
  component: IpdMar,
});
const ipdPharmacyRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/pharmacy",
  component: IpdPharmacy,
});
/** 2026-10-14 — the ward narcotic register (`ipd.emar.view`; the count needs `ipd.emar.give`, the act re-checks). */
const ipdNarcoticsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ipd/narcotics",
  component: IpdNarcotics,
});

/** E0.1 (decision 0064) — one day's copilot totals; aggregate only, it names nobody. */
const copilotHealthRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/copilot-health",
  component: CopilotHealthScreen,
});

/** #882 / decision 0053 — the CRK formulary worklist and sign screen. */
const crkFormularyRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/crk-formulary",
  component: CrkFormularyScreen,
});

/**
 * THE OPD DAY REPORT, department by department (owner, 2026-09-19). The dashboard panel links here
 * with the day it was showing, so the screen opens on the same day rather than jumping to today.
 */
/**
 * 20-U U5a — who is on now. Shows NOW and refreshes; `?at=<ISO instant>` pins the board to one
 * instant (a link to "who was on at 02:40"), and a value that is not an instant is ignored.
 */
const rosterOnNowRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/roster/on-now",
  // 20-U U5 — drawn inside the Doctor Desk frame, which owns the viewport (and draws the mode banner).
  staticData: { fullViewport: true },
  // 20-U I23 — `?stood=<ISO instant>` opens the board AS IT STOOD then (an inspection's link).
  validateSearch: (search: Record<string, unknown>): { at?: string; stood?: string } => ({
    at: typeof search.at === "string" && search.at.length <= 40 && !Number.isNaN(Date.parse(search.at)) ? search.at : undefined,
    stood: typeof search.stood === "string" && search.stood.length <= 40 && !Number.isNaN(Date.parse(search.stood)) ? search.stood : undefined,
  }),
  component: function RosterOnNowScreen() {
    const { at, stood } = rosterOnNowRoute.useSearch();
    return <RosterOnNow at={at} stood={stood} />;
  },
});

/**
 * 20-U U5b — the unit's month. `?team=<team id>&month=YYYY-MM` opens one unit's month (a link the
 * proposer's notice can carry); either missing falls back to the first unit and this IST month.
 */
const rosterMonthRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/roster/month",
  // 20-U U5 — drawn inside the Doctor Desk frame, which owns the viewport (and draws the mode banner).
  staticData: { fullViewport: true },
  validateSearch: (search: Record<string, unknown>): { team?: string; month?: string } => ({
    team: typeof search.team === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(search.team) ? search.team : undefined,
    month: typeof search.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(search.month) ? search.month : undefined,
  }),
  component: function RosterMonthScreen() {
    const { team, month } = rosterMonthRoute.useSearch();
    return <RosterMonth team={team} month={month} />;
  },
});

/**
 * 20-U U5c — my duties: the reader's own week, and "I can't do this" (a cover or a swap). `?at=<ISO
 * instant>` pins the page to one instant (a link "as it was at 07:40"); anything else is ignored.
 */
const rosterMyDutiesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/roster/my-duties",
  // Drawn inside the Doctor Desk frame, which owns the viewport (and draws the mode banner).
  staticData: { fullViewport: true },
  validateSearch: (search: Record<string, unknown>): { at?: string } => ({
    at: typeof search.at === "string" && search.at.length <= 40 && !Number.isNaN(Date.parse(search.at)) ? search.at : undefined,
  }),
  component: function RosterMyDutiesScreen() {
    const { at } = rosterMyDutiesRoute.useSearch();
    return <RosterMyDuties at={at} />;
  },
});

/**
 * 20-U U8 — the duty-evidence report: pick people and days, read the sheet, print it on the office's
 * A4 through the server-side rail. Facts only — the sheet never says what they mean.
 */
const rosterEvidenceRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/roster/evidence",
  // Drawn inside the Doctor Desk frame, which owns the viewport (and draws the mode banner).
  staticData: { fullViewport: true },
  component: function RosterEvidenceScreen() {
    return <RosterEvidence />;
  },
});

/** 20-U U8b — the AEBAS to-do list for the college's nodal officer. HMIS never talks to AEBAS. */
const rosterAebasRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/roster/aebas",
  staticData: { fullViewport: true },
  component: function RosterAebasScreen() {
    return <RosterAebas />;
  },
});

const opdDayReportRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/reports/opd-day",
  validateSearch: (search: Record<string, unknown>): { date?: string; period?: "day" | "week" | "month" } => ({
    date: typeof search.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(search.date) ? search.date : undefined,
    period: search.period === "week" || search.period === "month" || search.period === "day" ? search.period : undefined,
  }),
  component: function OpdDayReportRoute() {
    const { date, period } = opdDayReportRoute.useSearch();
    /* Both halves or neither: a period without its anchor would silently read as today. */
    return <OpdReportScreen initial={date === undefined ? undefined : { period: period ?? "day", date }} />;
  },
});

/**
 * ═══ FD-9 / THE OWNER'S RULING, 2026-09-03 — DESK ONE *IS* `/counter`, AND IT IS THE ONLY DOOR ═══
 *
 * *"LOOK CLAUDE, remove the old design.. let's start from fresh because things are not landing what
 * I am looking for. Let's only focus on one user right now. This user has access to registration,
 * appointment and billing."*
 *
 * So the three front-desk routes are ONE route. What was here before:
 *
 *   `/counter`      the registration seat, which had grown an appointment panel inside its
 *                   registration form — the thing the owner rejected by name ("the appointment is a
 *                   STAGE, not a field"), and which still carried a doctor dropdown at FD-8's close.
 *   `/registration` a second, older registration desk on its own route.
 *   `/appointment`  FD-7 T2's appointment seat, a third route for the middle of the same job.
 *
 * One person holding `patients.register` + `opd.appointments.manage` + `billing.invoice.issue` had
 * to walk between all three to serve one walk-in, losing the patient in hand at every hop — FD-2's
 * diagnosis measured three route changes per patient. `DeskOne` is one screen with five stages and
 * a dossier column that holds the person across all of them.
 *
 * ═══ WHY THE OTHER TWO ARE DELETED RATHER THAN REDIRECTED ═══
 *
 * A redirect leaves a second name for one screen — in the router, in the module manifest, in every
 * bookmark, and in the caddyfile census. That is exactly the two-doors problem that put the owner
 * on the wrong counter in FD-1 and had them report the right screen as broken. The precedent is
 * this file's own, one phase old: `counter-desk.tsx` and `opd-vitals.tsx` were deleted, not aliased.
 *
 * ═══ IT MOUNTS INSIDE THE SHELL AND COVERS IT, AND THAT IS DELIBERATE ═══
 *
 * The design has its own header, its own command key and its own dock; the application's nav bar
 * above it would be a second, competing set of doors. `.d1` is `position: fixed; inset: 0`, so the
 * desk owns the viewport while it is mounted — and it stays a CHILD of `authedRoute`, so it keeps
 * the token guard, the query client and the providers every other screen has, and `<Link>`
 * navigation out of it (the palette's "my figures") still works. Signing out lives in the dock.
 */
/**
 * ═══ FD-26 — `/registration` IS A DESK ONE SEAT, NOT A SCREEN OF ITS OWN ═══
 *
 * The long comment above records why FD-9 deleted this route: one person served a walk-in by walking
 * between three screens, losing the patient in hand at every hop, so the three became stages of one
 * session at `/counter`. FD-25 brought the route back for a hospital that staffs three chairs, and
 * built a NEW SCREEN behind it. The owner saw the result and rejected it on 2026-09-06:
 *
 *   *"just like Desk One screen which has all three screens in one URL, we need to have the same 3
 *   screen but on different URL too… Just mimic the Desk One screen but bifurcated in three. Don't
 *   change the UX or UI, keep as it is… the current build has made it worse."*
 *
 * So the ROUTE stays and the SCREEN goes: `registration.tsx` is deleted and this path mounts
 * `DeskOne` projected to one stage. What the copy had lost, measured against the original in a
 * browser, is itemised in `screens/desk-one/model.ts`'s `Seat` block — the tell-apart line, the
 * restricted pill, "this is them" on a duplicate, and a doctor dropdown inside the registration form
 * that FD-8 had already had removed by name.
 *
 * IT IS STILL NOT A SECOND NAME FOR DESK ONE, which is the defect FD-9's deletion was about.
 * Different permission, different person, one stage instead of five. `shell-nav.test.tsx` pins that
 * a holder of both grants is offered each exactly once and that `/counter` is not a fourth row.
 *
 * ═══ AND IT OWNS THE VIEWPORT NOW, WHICH REVERSES THIS ROUTE'S OWN PREVIOUS ARGUMENT ═══
 *
 * The paragraph that stood here said the opposite — "NO `staticData.fullViewport`, DELIBERATELY" —
 * on the reasoning that a seat clerk is one of three and needs the nav to reach the rest of the
 * application. That reasoning was sound and its result was not: on this deployment the nav wraps to
 * three rows and, with the mode banner and a screen-title row, spends about 200px before the work
 * starts, which is most of what the owner called worse. The owner was asked directly and ruled that
 * the seats own the whole screen exactly as Desk One does.
 *
 * The need the old paragraph named is real and is met differently: the header's breadcrumb becomes
 * three buttons (the seat switcher), the patient in hand travels with the clerk, F8 opens the
 * application's own command palette over every screen and patient the person may see, and Sign out
 * lives in the dock. See `screens/desk-one/seat-shell.tsx` and `desk-one.tsx`'s header.
 */
const registrationRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/registration",
  /*
    `?new=true`, the same one-shot shape `counterDeskRoute` takes below and for the same caller: the
    global F4 chord, meaning "a new patient is in front of me". The desk consumes it with a
    replace-navigate against THIS route (`SEAT_ROUTE[seat]`), so a second press retriggers.
  */
  validateSearch: (search: Record<string, unknown>): { new?: boolean } => ({
    new: search.new === true || search.new === "true" ? true : undefined,
  }),
  /*
    FD-26 — the seats own the viewport for the same reason `/counter` does, and the paragraph above
    records why the opposite was tried first. `.d1` is `position: fixed; inset: 0`; without this the
    shell renders its header and every nav link UNDERNEATH it — invisible, unclickable, and still in
    the tab order, which is the FD-11 defect by name.
  */
  staticData: { fullViewport: true },
  component: function RegistrationSeat() { return <DeskOne seat="registration" />; },
});

/**
 * ═══ FD-25 — `/appointment` IS BACK, ON THE *WRITE* GRANT ═══
 *
 * The third of FD-9's three deleted front-desk routes, and the last to return. Like
 * `/registration` it is a SEAT rather than a second name for Desk One, and the permission is what
 * makes that true: `opd.appointments.manage`, the WRITE, as against `/opd/appointments` which is
 * gated on `.read` and is the supervisor's browse of anybody's book.
 *
 * The two are not duplicates. This one is organised around ONE PATIENT — who is this, when can they
 * come, book it — and it carries the rebooking rail, which is the only surface in the product that
 * answers "the doctor is away, who do I have to call?".
 *
 * ═══ FD-26 — IT IS DESK ONE'S APPOINTMENT STAGE NOW, AND THAT IS THE OWNER'S "(Walkin/Future)" ═══
 *
 * FD-25's screen booked FUTURE slots and nothing else: the walk-in half — the complaint box, the
 * triage-ranked department board, the wait bars, the per-doctor assign — simply was not on it, so
 * the chair whose whole job is "who does this person see" could not answer it. The owner named both
 * halves when asking for the seats. Desk One's stage has always had both, so the route mounts it.
 *
 * The rebooking rail was the one thing the deleted screen had that the stage did not, so it was
 * PORTED rather than deleted with it — `screens/desk-one/rebooking-rail.tsx`, mounted on this seat
 * only. `staticData.fullViewport`, like the other two: see `registrationRoute` above.
 */
const appointmentRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/appointment",
  staticData: { fullViewport: true },
  component: function AppointmentSeat() { return <DeskOne seat="appointment" />; },
});

const counterDeskRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/counter",
  /*
    `?new=true` is the one search parameter this screen takes, and it exists for exactly one caller:
    the global F4 chord (`lib/keyboard.tsx`), which means "a new patient is in front of me" from
    anywhere in the app. It lands the desk on its enrolment stage instead of its search stage. It is
    one-shot — the desk consumes it with a replace-navigate — so a second press retriggers it, which
    is the discipline `/registration` used before it was deleted.
  */
  validateSearch: (search: Record<string, unknown>): { new?: boolean } => ({
    new: search.new === true || search.new === "true" ? true : undefined,
  }),
  /*
    `.d1` is `position: fixed; inset: 0` with an opaque ground, so the desk owns the viewport while
    it is mounted. Without this the shell rendered its header and sixteen nav links UNDERNEATH it —
    invisible, unclickable, and still in the tab order. See `StaticDataRouteOption` above.
  */
  staticData: { fullViewport: true },
  component: DeskOne,
});

/**
 * ═══ FD-5 / OWNER RULING 2026-09-02 — BAY ONE *IS* `/opd/vitals` NOW ═══
 *
 * VD-2 D1 mounted Bay One BESIDE the shipped `opd-vitals.tsx` for the reason the registration seat
 * sat beside the old counter: a shipped screen and an unproven layout should never be in one diff.
 * The bay's seven stories have run, and the owner ruled the same way they ruled for the counter —
 * *"keep the new design not the old one"* — so `opd-vitals.tsx` and its suite are DELETED and the
 * bay takes the path. Not a redirect: a second name for one screen is the two-doors problem that
 * put the owner on the wrong counter in the first place.
 *
 * `opdManifest.menu` keeps `{ path: "/opd/vitals", permission: "opd.vitals.record" }` unchanged,
 * which is why `nav-parity.test.ts` still passes — the bay has always required the same grant as
 * the screen it replaces.
 */
/**
 * FD — the desk outside the consultation room: scan the slip's QR, see whose visit it matched, and
 * photograph the paper. See `slip-capture.tsx` for why the read-back is not optional.
 */
const slipCaptureRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/slips",
  component: SlipCapture,
  // UX-AUDIT 2026-09-28 · BOARD — the slip desk wears the station shell, which owns the viewport.
  staticData: { fullViewport: true },
});

const vitalsBayRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/vitals",
  component: VitalsBay,
});

/**
 * FD-1 T4 / D4 — "your figures", the registration clerk's own account, inside the seat's alias
 * layer; Escape returns to the seat with the patient in hand untouched.
 */
const counterFiguresRoute = createRoute({
  getParentRoute: () => authedRoute,
  // FD-2 — `/counter/figures`, following the seat off `/counter/seat`. It was never a nav row and
  // is reached only from the seat's header, so this rename costs nothing a clerk has memorised.
  path: "/counter/figures",
  component: function CounterFiguresRoute() {
    const navigate = useNavigate();
    return (
      <CounterFigures
        onBack={() => { void navigate({ to: "/counter" }); }}
        onGo={(href) => { void navigate({ to: href as never }); }}
      />
    );
  },
});

const patientRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/patients/$patientId",
  component: PatientDetail,
});

const mergeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/merge",
  component: MergeReview,
});

const approvalsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/approvals",
  // PHASE O T3 — the alerts bell deep-links one card: `/approvals?focus=<approvalId>`. The inbox
  // scrolls to it and marks it, so a reader who tapped a bell lands on the thing the bell was
  // about instead of on a list they then have to search.
  validateSearch: (search: Record<string, unknown>): { focus?: string } => ({
    focus: typeof search.focus === "string" ? search.focus : undefined,
  }),
  component: ApprovalsInbox,
});

/**
 * PHASE O T4 — a person's own reach settings. NO NAV ROW, deliberately: it is linked from the
 * alerts bell's footer, and a settings page somebody visits twice a year does not earn a line
 * of chrome on every seat's sidebar for ever. The caddy SPA census gains it; the nav one does not.
 */
/**
 * E2.2 (decision 0069) — my leave, and a department head's "to decide". NO NAV ROW: every person
 * holds it, so it is linked from the desk's close band and the Waiting-for-me lines (like `/me/reach`).
 */
const myLeaveRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/roster/leave",
  component: MyLeave,
});

/** E0.1 TASK ENGINE (issue #713) — My tasks: a worker's one list, built for a phone (390 px). */
const myTasksRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/tasks",
  component: MyTasks,
});

/** E1.7 BIO-MEDICAL WASTE (issue #724) — the BMW supervisor's board: 16:9, bags on site with their 48-hour clocks. */
const bmwBoardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/bmw",
  component: BmwBoard,
});

/** E1.7 — the waste handler's phone (390 px): new bag with its label, scan → weigh → done. */
const bmwHandleRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/bmw/handle",
  component: BmwHandle,
});

/** E1.7 — the monthly report and the annual Form IV figures, read off the bags, with CSV. */
const bmwReportsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/bmw/reports",
  component: BmwReports,
});

/** E2.4 LINEN (issue #728) — the linen supervisor's board: 16:9, wards below par first, laundry out and in, weekly loss. */
const linenBoardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/linen",
  component: LinenBoard,
});

/** E2.4 — the linen handler's phone (390 px, Hindi first): pick a ward, count with big steppers, save. */
const linenHandleRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/linen/handle",
  component: LinenHandle,
});

/** LD-1 (#978) — the laundry floor (16:9): soiled room, batches through the machines, what needs the supervisor. */
const linenPlantRoute = createRoute({ getParentRoute: () => authedRoute, path: "/linen/plant", component: LinenPlant });
/** LD-1 — the linen store (16:9): wards against par, due out today, beds waiting for linen, batches at the vendor. */
const linenStoreRoute = createRoute({ getParentRoute: () => authedRoute, path: "/linen/store", component: LinenStore });
/** LD-1 — the runner's phone (390 px, Hindi first): soiled out, clean in, both signed; seal a bag; place a hold. */
const linenRoundsRoute = createRoute({ getParentRoute: () => authedRoute, path: "/linen/rounds", component: LinenRounds });
/** LD-2 (#979) — the vendor laundry desk (16:9): challans and dock returns, the month's report and recovery, bills, licences. */
const linenVendorRoute = createRoute({ getParentRoute: () => authedRoute, path: "/linen/vendor", component: LinenVendor });
/** LD-2 — the uniform counter (16:9): one dirty for one clean, issue up to three, the leavers' no-dues list. */
/** LD-2 setup (#1014) — vendors with rates and turnaround, item replacement cost, plant licences, uniform roles. Reached from the laundry tabs. */
const linenSetupRoute = createRoute({ getParentRoute: () => authedRoute, path: "/linen/setup", component: LinenSetup });
const linenUniformsRoute = createRoute({ getParentRoute: () => authedRoute, path: "/linen/uniforms", component: LinenUniforms });

/** E0.1 TASK ENGINE — the supervisor's task board: 16:9, open work by floor, late first, worker load. */
const tasksBoardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/tasks/board",
  component: TasksBoard,
});

/** E1.4 HOUSEKEEPING (issue #721) — the housekeeping supervisor's board: 16:9, open cleans by floor, late first. */
const housekeepingBoardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/housekeeping",
  component: HousekeepingBoard,
});

/** HK-1 (#973) — the shift rota (floor-wise, area-wise, bed-wise) and the housekeeping setup (areas, QR, checklists, staff). */
const housekeepingRotaRoute = createRoute({ getParentRoute: () => authedRoute, path: "/housekeeping/rota", component: HkRota });
const housekeepingSetupRoute = createRoute({ getParentRoute: () => authedRoute, path: "/housekeeping/setup", component: HkSetup });
/** HK-2 (#974) — reports: a floor's shift, inspections, monthly consumables, the contractor report. */
const housekeepingReportsRoute = createRoute({ getParentRoute: () => authedRoute, path: "/housekeeping/reports", component: HkReports });

/** E1.5 MAINTENANCE (issue #722) — the maintenance supervisor's board: 16:9, open repairs by floor, critical first. */
const maintenanceBoardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/maintenance",
  component: MaintenanceBoard,
});

/** E1.6 TRANSPORT (issue #723) — the transport supervisor's board: 16:9, open moves, late first, escort in words. */
const transportBoardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/transport",
  component: TransportBoard,
});

/** E1.6 TRANSPORT — the request sheet: a patient move, a sample run or a document run (phone and desk). */
const transportRequestRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/transport/request",
  component: TransportRequest,
});

/** CN-1 CANTEEN (issue #977) — the counter till, the day close, setup and finance. */
const canteenTillRoute = createRoute({ getParentRoute: () => authedRoute, path: "/canteen/till", component: CanteenTill });
const canteenCloseRoute = createRoute({ getParentRoute: () => authedRoute, path: "/canteen/close", component: CanteenClose });
const canteenSetupRoute = createRoute({ getParentRoute: () => authedRoute, path: "/canteen/setup", component: CanteenSetup });
const canteenFinanceRoute = createRoute({ getParentRoute: () => authedRoute, path: "/canteen/finance", component: CanteenFinance });

/** E4.4 DIET (issue #736) — the ward diet sheet (390 px first): diet, NPO, allergies and the next tray per bed. */
const dietWardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/diet/ward",
  component: DietWard,
});

/** E4.4 DIET — the kitchen board (16:9): every ward's list for one meal, print (A4 + labels), dispatch. */
const dietKitchenRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/diet/kitchen",
  component: DietKitchen,
});

/** E4.4 DIET — the dietician's consult queue and the meal rounds' cut-offs. */
const dietConsultsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/diet/consults",
  component: DietConsults,
});

const myReachRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/me/reach",
  component: MyReach,
});

const opdAdminRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/admin",
  component: OpdAdmin,
});

/**
 * ═══ GAP-CLOSURE B3 — TWELVE FORWARDING ADDRESSES INTO THE OFFICE ═══
 *
 * The stores screens folded into `/pharmacy/office` as pages of its header menu. Each old path is
 * kept, as `/pharmacy/counter` was in parity P1: no component, no nav row — a bookmark or a link from
 * another screen lands on the same screen inside the office (`OFFICE_REDIRECTS` names the page). None
 * of the twelve screens read a query string, so there is none to carry: the office's own `view` and
 * `page` are the whole of the address.
 */
function toOffice(path: string): never {
  const at = OFFICE_REDIRECTS[path];
  if (at === undefined) throw new Error(`no office page for ${path}`);
  throw redirect({ to: "/pharmacy/office", search: { view: at.view, page: at.page } });
}

const formularyAdminRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/formulary/admin",
  beforeLoad: () => toOffice("/formulary/admin"),
});

const materialsItemsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/materials/items",
  beforeLoad: () => toOffice("/materials/items"),
});

const materialsVendorsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/materials/vendors",
  beforeLoad: () => toOffice("/materials/vendors"),
});

const materialsGrnRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/materials/grn",
  beforeLoad: () => toOffice("/materials/grn"),
});

const otListRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ot/list",
  component: OtList,
});

const otBookRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ot/book",
  component: OtBook,
});

/** The cockpit is per CASE — see the NAV comment for why it carries no menu entry. */
const otCockpitRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ot/cockpit/$caseId",
  component: OtCockpit,
});

const otRecoveryRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ot/recovery",
  component: OtRecovery,
});

/** PLAN 17b T8 — the laboratory's four screens. Paths match `labManifest.menu` exactly. */
/**
 * PARITY P1 (2026-09-24) — `/pharmacy/counter` IS RETIRED INTO THE DESK, as PD-D7 planned: the desk
 * prints, keeps the short book and knows the shift, which were the last things only the old counter
 * did (and it printed only by `window.print`). What stays is a FORWARDING ADDRESS, the
 * `legacySeatRoute` shape below: no component, no nav row, no manifest entry — a bookmark on a
 * counter PC lands on the desk instead of a blank page. The server's counter routes stay; the desk
 * uses them.
 */
const pharmacyCounterRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/counter",
  beforeLoad: () => { throw redirect({ to: "/pharmacy/desk" }); },
});

/**
 * PHASE PD — THE PHARMACY DESK (PD-3). Two paths, one screen: `/pharmacy/desk` with nobody in hand,
 * and `/pharmacy/desk/<dispense id>` with a ticket in hand, so the owner's queue can open a ticket in
 * a new tab and a reload keeps the patient at the window (PD-D7). Full viewport, as `/counter` is:
 * `.d1` owns the screen. `/pharmacy/counter` now forwards here (parity P1).
 */
const pharmacyDeskRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/desk",
  staticData: { fullViewport: true },
  component: function PharmacyDeskIdle() { return <PharmacyDesk ticketId={null} />; },
});

/**
 * Spec #1068 — the pharmacy waiting-area TV. `fullViewport` and no shell: a TV shows the board and nothing else (the
 * imaging hall board's rule), behind `pharmacy.display.read` on the server.
 */
const pharmacyDisplayRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/display",
  component: PharmacyDisplay,
  staticData: { fullViewport: true },
});

const pharmacyDeskTicketRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/desk/$ticketId",
  staticData: { fullViewport: true },
  component: function PharmacyDeskTicket() {
    const { ticketId } = pharmacyDeskTicketRoute.useParams();
    return <PharmacyDesk ticketId={ticketId} />;
  },
});

/**
 * PD-9 (owner ruling 2026-09-19) — where the PRESCRIBER reads the pharmacy's request and decides it.
 * Reached from the request on the doctor's own desk; the server lets nobody else read or decide it.
 */
const pharmacyAuthoriseRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/authorisations/$authorisationId",
  component: function PharmacyAuthoriseRoute() {
    const { authorisationId } = pharmacyAuthoriseRoute.useParams();
    return <PharmacyAuthorise authorisationId={authorisationId} />;
  },
});

const pharmacyItemsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/items",
  beforeLoad: () => toOffice("/pharmacy/items"),
});

/** PHARMACY P2 — the register of pharmacists; a page of the office's Law side since B3. */
const pharmacyPharmacistsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/pharmacists",
  beforeLoad: () => toOffice("/pharmacy/pharmacists"),
});

/** PHARMACY P4 — the reorder list; a page of the office's Buy side since B3. */
const pharmacyReorderRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/reorder",
  beforeLoad: () => toOffice("/pharmacy/reorder"),
});

/**
 * PARITY P2 — the pharmacy's back office. Path matches `pharmacyManifest.menu`. B3: `?view=<side>` and
 * `&page=<entry>` are where the person is in it, so a reload and back/forward land there.
 */
const pharmacyOfficeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/office",
  validateSearch: (search: Record<string, unknown>): { view?: string; page?: string; day?: string; month?: string } => ({
    ...(typeof search.view === "string" ? { view: search.view } : {}),
    ...(typeof search.page === "string" ? { page: search.page } : {}),
    // #1065 — the Exceptions page's IST day (the 08:00 digest's bell row opens it).
    ...(typeof search.day === "string" ? { day: search.day } : {}),
    // #1066 — the cycle count tracker's month (YYYY-MM).
    ...(typeof search.month === "string" ? { month: search.month } : {}),
  }),
  component: PharmacyOffice,
});

/** PARITY P5 — the same office, opened on its Reports side. Path matches `pharmacyManifest.menu`. */
const pharmacyOfficeReportsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/office/reports",
  component: PharmacyOfficeReports,
});

/** PLAN 14c, first slice — stock counts; a page of the office's Stock side since B3. */
const materialsCountsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/materials/counts",
  beforeLoad: () => toOffice("/materials/counts"),
});

/** 2026-09-17 — stock transfers; a page of the office's Stock side since B3. */
const materialsTransfersRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/materials/transfers",
  beforeLoad: () => toOffice("/materials/transfers"),
});

/** PHARMACY P12 — the leakage triangle. Path matches `pharmacyManifest.menu`. */
const pharmacyLeakageRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/leakage",
  component: PharmacyLeakage,
});

/** PHARMACY P9 — the Schedule H1 register; a page of the office's Law side since B3. */
const pharmacyH1RegisterRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/registers/h1",
  beforeLoad: () => toOffice("/pharmacy/registers/h1"),
});

/** PHARMACY P19 — the walk-in retail counter and its licence. Paths match `pharmacyManifest.menu`. */
const pharmacyRetailRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/retail",
  component: PharmacyRetail,
});

const pharmacyRetailLicenceRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/retail-licence",
  beforeLoad: () => toOffice("/pharmacy/retail-licence"),
});

/** PHARMACY P20 — paper dispenses; a page of the office's Stock side since B3. */
const pharmacyDowntimeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pharmacy/downtime",
  beforeLoad: () => toOffice("/pharmacy/downtime"),
});

const outsideTestsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ordering/outside-tests",
  component: OutsideTests,
});

const labDeskRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/lab/desk",
  component: LabDesk,
  /** PLAN 17-F F1 — the station shell draws its own header, lane and list. */
  staticData: { fullViewport: true },
});

const labCollectionRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/lab/collection",
  component: LabCollection,
  /** PLAN 17-F F1 — the station shell draws its own header, lane and list. */
  staticData: { fullViewport: true },
});

/**
 * PLAN 18a T9 — the imaging department's routes. The ones with a NAV entry match
 * `radiologyManifest.menu` exactly (`nav-parity.test.ts` enforces that rather than trusting it).
 *
 * ═══ #1087 (IM8) — FIVE FORWARDING ADDRESSES ═══
 *
 * The worklist, the diary, the portable round and the two 18a study addresses are no longer screens of
 * their own. Each path is kept — printed slips, bookmarks and alert links carry them (DECIDED: forward,
 * never delete) — and lands where that work is done now:
 *
 *   · `/radiology/diary`                    → the desk, diary view (`?view=diary`);
 *   · `/radiology/portable`                 → the rooms, portable view (`?view=portable`);
 *   · `/radiology/studies/$id`              → the rooms with that study on the table (`?study=`);
 *   · `/radiology/studies/$id/report`       → the reading room with that study in hand (`?study=`);
 *   · `/radiology/worklist`                 → the person's OWN list, decided by the grants they hold
 *     (`worklistDoor`): a reporter to Reading, a radiographer to Rooms, a nurse to Prep, the desk to
 *     the Desk. Grants live in the auth context, not in `beforeLoad`, so this one is a component.
 *
 * None carries a NAV row, a manifest entry or a permission of its own; each target's own route and
 * server guards are what they always were.
 *
 * **`/pcpndt/form-f/$studyId` is deliberately unlisted.** `pcpndtManifest` declares no menu at all,
 * because a list of Form F rows is a list of pregnant women by name and the one thing the statutory
 * register must not become is a searchable surface.
 */
/** #1087 — the desk's header views: the counter (no `?view=`) and the diary (`?view=diary`). */
const radiologyReceptionRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/reception",
  validateSearch: (search: Record<string, unknown>): { view?: DeskView } => ({
    view: search.view !== "counter" && (DESK_VIEWS as readonly unknown[]).includes(search.view) ? (search.view as DeskView) : undefined,
  }),
  component: function RadiologyReceptionScreen() {
    const { view } = radiologyReceptionRoute.useSearch();
    return <RadiologyReception view={view ?? "counter"} />;
  },
  /** PLAN 18-S RS1 — the station shell draws its own header, lane and list. */
  staticData: { fullViewport: true },
});

/** #1087 — a forwarding address: each person to their own list (see the block above). */
const radiologyWorklistRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/worklist",
  component: RadiologyWorklistDoor,
  staticData: { fullViewport: true },
});

/**
 * PLAN 18-S RS8a — the reading room: one route, `?study=` names the study in hand (none = the
 * worklist). Behind `radiology.reports.write` on the server. The classic report screen's address
 * (`/radiology/studies/$studyId/report`) forwards here with `?study=` (#1087).
 */
const radiologyReadingRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/read",
  validateSearch: (search: Record<string, unknown>): { study?: string; view?: "criticals" | "followups" | "peer" | "tele" | "asks" } => ({
    study: typeof search.study === "string" && /^[0-9A-Z]{26}$/.test(search.study) ? search.study : undefined,
    /** 18-S RS8b — the critical calls; 18-S RS8c — follow-ups, peer review, night & outside reads; #1087 — override asks. */
    view: search.view === "criticals" || search.view === "followups" || search.view === "peer" || search.view === "tele" || search.view === "asks" ? search.view : undefined,
  }),
  component: function RadiologyReadingScreen() {
    const { study, view } = radiologyReadingRoute.useSearch();
    return <RadiologyReading studyId={study ?? null} view={view ?? "list"} />;
  },
  staticData: { fullViewport: true },
});

/** PLAN 18-S RS2b — the portable round. #1087: a header view of the rooms; this address forwards there. */
const radiologyPortableRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/portable",
  beforeLoad: () => { throw redirect({ to: "/radiology/room", search: { view: "portable" } }); },
});

/**
 * PLAN 18-S RS6 — the modality rooms: one route, its header views (`?view=`; #1087 adds the portable
 * round), the machine and the patient on the table in the search (`?machine=CT-1&study=…`), so a
 * reload keeps both.
 */
const radiologyRoomRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/room",
  validateSearch: (search: Record<string, unknown>): { view?: RoomViewKey; machine?: string; study?: string } => ({
    view: (ROOM_VIEWS as readonly unknown[]).includes(search.view) ? (search.view as RoomViewKey) : undefined,
    machine: typeof search.machine === "string" && search.machine !== "" ? search.machine : undefined,
    study: typeof search.study === "string" && search.study !== "" ? search.study : undefined,
  }),
  component: function RadiologyRoomScreen() {
    const search = radiologyRoomRoute.useSearch();
    return <RadiologyRoom search={search} />;
  },
  staticData: { fullViewport: true },
});

/** PLAN 18-S RS9 — report hand-over: the release register, film and CD on request, the named collector. */
const radiologyReportsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/reports",
  component: RadiologyReports,
  staticData: { fullViewport: true },
});

/** PLAN 18-S RS3 — the desk's diary. #1087: a header view of the desk; this address forwards there. */
const radiologyDiaryRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/diary",
  beforeLoad: () => { throw redirect({ to: "/radiology/reception", search: { view: "diary" } }); },
});

/**
 * PLAN 18-S RS3 — the waiting-hall TV. `fullViewport` and NO station shell: a TV shows the board and
 * nothing else (the OPD board's rule), behind `radiology.display.read` on the server.
 */
const radiologyDisplayRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/display",
  component: RadiologyDisplay,
  staticData: { fullViewport: true },
});

/**
 * PLAN 18-S RS4 — the Setup station: one route, three header views (`?view=`), all behind
 * `radiology.devices.manage` on the server.
 */
const radiologySetupRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/setup",
  validateSearch: (search: Record<string, unknown>): { view?: SetupView } => ({
    view: (SETUP_VIEWS as readonly unknown[]).includes(search.view) ? (search.view as SetupView) : undefined,
  }),
  component: function RadiologySetupScreen() {
    const { view } = radiologySetupRoute.useSearch();
    return <RadiologySetup view={view ?? "machines"} />;
  },
  staticData: { fullViewport: true },
});

/**
 * PLAN 18-S RS10 — the Supervisor & HOD station. `?view=` picks one of the eight header views and
 * `?item=` takes an escalation in hand (the floor's list links there).
 */
const radiologyHodRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/hod",
  validateSearch: (search: Record<string, unknown>): { view?: HodView; item?: string } => ({
    view: (HOD_VIEWS as readonly unknown[]).includes(search.view) ? (search.view as HodView) : undefined,
    item: typeof search.item === "string" && search.item.length <= 200 ? search.item : undefined,
  }),
  component: function RadiologyHodScreen() {
    const { view, item } = radiologyHodRoute.useSearch();
    return <RadiologyHod view={view ?? "floor"} item={item ?? null} />;
  },
  staticData: { fullViewport: true },
});

/**
 * PLAN 18-S RS5 — the prep & safety bay. `?study=<id>` takes a study in hand (the study console's
 * contrast link uses it for a patient already on the table, who is no longer in the bay's list).
 */
const radiologyPrepRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/prep",
  component: RadiologyPrep,
  validateSearch: (search: Record<string, unknown>): { study?: string } =>
    typeof search.study === "string" && search.study !== "" ? { study: search.study } : {},
  staticData: { fullViewport: true },
});

/**
 * PLAN 18-S RS7 — the Ultrasound & PCPNDT station: one route, four header views (`?view=`), each
 * behind its own grant on the server (room: Form F write; Form F register: Form F read; registration
 * and monthly return: registrations read).
 */
const radiologyUsgRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/usg",
  validateSearch: (search: Record<string, unknown>): { view?: UsgView } => ({
    view: (USG_VIEWS as readonly unknown[]).includes(search.view) ? (search.view as UsgView) : undefined,
  }),
  component: function RadiologyUsgScreen() {
    const { view } = radiologyUsgRoute.useSearch();
    return <RadiologyUsg view={view ?? "room"} />;
  },
  staticData: { fullViewport: true },
});

/** PLAN 18a T9 — the study console's address. #1087: it opens the same study in the rooms. */
const radiologyStudyRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/studies/$studyId",
  beforeLoad: ({ params }) => { throw redirect({ to: "/radiology/room", search: { study: params.studyId } }); },
});

/** PLAN 18a T9 — the classic report screen's address. #1087: it opens the same study in the reading room. */
const radiologyReportRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/studies/$studyId/report",
  beforeLoad: ({ params }) => { throw redirect({ to: "/radiology/read", search: { study: params.studyId } }); },
});

const pcpndtFormFRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/pcpndt/form-f/$studyId",
  component: PcpndtFormF,
});

/**
 * PLAN 18c T1 / D11 — ONE route for five registers. The AERB inspector asks for the licences, the
 * QA records, the dose register, the badge readings and what is overdue, and they are five tabs of
 * one screen rather than five paths, because they are one file.
 */
const radiationSafetyRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/radiology/radiation-safety",
  component: RadiationSafety,
  /** PLAN 18-S RS1 — the station shell draws its own header, lane and list. */
  staticData: { fullViewport: true },
});

const labBenchRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/lab/bench",
  component: LabBench,
  /** PLAN 17-F F1 — the station shell draws its own header, lane and list. */
  staticData: { fullViewport: true },
});

const labVerifyRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/lab/verify",
  component: LabVerify,
  /** PLAN 17-F F1 — the station shell draws its own header, lane and list. */
  staticData: { fullViewport: true },
});
/** PLAN 17c T5 — the report centre. Path matches `labManifest.menu` exactly. */
const labReportsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/lab/reports",
  component: LabReports,
  /** PLAN 17-F F1 — the station shell draws its own header, lane and list. */
  staticData: { fullViewport: true },
});

/** Decision 0061 — quick entry: search a patient, type values, an editable flagged report. */
/** OWNER 2026-10-11 — the quick chain (spec SPEC-lab-quick-chain-2026-10-11.md). Each station draws its own shell. */
const labCounterRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/lab/counter",
  component: () => <LabDesk mode="counter" />,
  staticData: { fullViewport: true },
});
const labQCollectRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/lab/qcollect",
  component: LabQCollect,
  staticData: { fullViewport: true },
});
const labQBenchRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/lab/qbench",
  component: LabQBench,
  staticData: { fullViewport: true },
});
const labQReportsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/lab/qreports",
  component: LabQReports,
  staticData: { fullViewport: true },
});

/**
 * Owner 2026-10-13 (#768) — lab numbers. #777 folded it into Hospital numbers as the Lab tab; the old
 * address (a bookmark, a link) forwards there with the Lab tab chosen.
 */
const labMetricsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/lab/metrics",
  beforeLoad: () => { throw redirect({ to: "/reports/numbers", search: { tab: "lab" } }); },
});

/** Owner 2026-10-13 (#777) — Hospital numbers: Lab / Imaging / Pharmacy tabs, each on its own grant. */
const hospitalNumbersRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/reports/numbers",
  validateSearch: (search: Record<string, unknown>): { tab?: NumbersTab } => ({
    tab: (NUMBERS_TABS as readonly unknown[]).includes(search.tab) ? (search.tab as NumbersTab) : undefined,
  }),
  component: function HospitalNumbersRoute() {
    const { tab } = hospitalNumbersRoute.useSearch();
    return <HospitalNumbers initialTab={tab} />;
  },
});

const labQuickRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/lab/quick",
  component: LabQuick,
  staticData: { fullViewport: true },
});

const opdAppointmentsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/appointments",
  component: OpdAppointments,
});

const opdDeskRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/desk",
  component: OpdDesk,
  /*
    UX-AUDIT 2026-09-28 — the OPD QUEUE desk now draws the station shell (header, lane, list), like
    the lab's stations; opening a visit is Desk One's. See docs/superpowers/decisions/2026-09-28-opd-desk.md.
  */
  staticData: { fullViewport: true },
});

const opdConsultRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/consult",
  component: OpdConsult,
  /*
    CONSULT V2 (owner, 2026-09-23) — the consult draws three full-height columns of its own, the left
    one carrying the hospital's mark and the way home, like a chat app's sidebar. The shell's header
    would sit above them and split the columns, so the route owns the viewport as Desk One does.
    F8 (the palette) and every global chord still work: the providers are not conditional.
  */
  staticData: { fullViewport: true },
});

/**
 * CONSULT V2 (owner, 2026-09-23) — one patient in its own browser tab, opened from a card's new-tab icon.
 * The same screen, focused on that visit; D17's lease decides whether this tab may write.
 */
const opdConsultFocusRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/consult/$encounterId",
  component: function OpdConsultFocus(): React.ReactElement {
    const { encounterId } = opdConsultFocusRoute.useParams();
    return <OpdConsult focusEncounterId={encounterId} />;
  },
  staticData: { fullViewport: true },
});

/**
 * FD-30 — the OPD-door scribe. No search parameters: the visit is TYPED OR SCANNED into the screen's
 * own box (one input, both roads — the prescription QR encodes exactly the visit number), so there
 * is no deep link to validate and no state to carry between patients.
 */
const opdScribeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/scribe",
  component: OpdScribe,
});

/** Owner ruling 2026-10-06 — the day's visits closed from the doctor's paper: the doctor's look, the supervisor's reopen. */
const paperConsultsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/paper-consults",
  component: PaperConsults,
});

/** Decision 0048 (owner 2026-10-07) — sets for the phone consult: offered to the department, read in full, signed by the unit head. */
const opdSetsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/sets",
  component: OpdSets,
});

const opdDisplayRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/display",
  // The optional comma-separated room filter (flag ⑯); no `rooms` ⇒ every session of the day.
  validateSearch: (search: Record<string, unknown>): { rooms?: string } => ({
    rooms: typeof search.rooms === "string" ? search.rooms : undefined,
  }),
  component: OpdDisplay,
});

/**
 * ═══ FD-26 — THE CASHIER KEEPS ITS BODY AND PUTS ON DESK ONE'S FRAME (OWNER RULING) ═══
 *
 * The other two seats ARE Desk One, projected to one stage. This one is not, and the owner ruled it
 * so on 2026-09-06 when the trade was put to them: Desk One's bill stage renders the fee the server
 * quoted and takes one tender, while `billing-counter.tsx` builds lines, discounts them against an
 * approval id, mixes and part-pays tenders, extends credit, captures PAN / Form 60, reads
 * `patient_coverages` for the corporate card, shows package balances and prints the invoice.
 * *"Desk One's frame, all money controls kept."*
 *
 * `SeatShell` is that frame and `BillingCounter` is untouched — which is the property that matters,
 * because its 31 tests are the only instrument over money that already ships.
 */
const billingRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/billing",
  // The OPD desk hands a walk-in straight to the counter as `/billing?encounterId=…` (flag ⑧);
  // without one the cashier types or scans the encounter id at the counter. #658 — the card
  // recognition counter also hands over `?coupon=` (comma-separated codes) to fill the coupon field.
  validateSearch: (search: Record<string, unknown>): { encounterId?: string; coupon?: string } => ({
    encounterId: typeof search.encounterId === "string" ? search.encounterId : undefined,
    coupon: typeof search.coupon === "string" ? search.coupon : undefined,
  }),
  staticData: { fullViewport: true },
  component: function BillingSeat() {
    return (
      <SeatShell seat="billing">
        <BillingCounter seated />
      </SeatShell>
    );
  },
});

// One ledger, one screen (T14): dues and advances are the same instrument, so they share a route.
const billingDuesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/billing/dues",
  component: BillingDues,
});

// The cashier's own drawer (T15): float, denomination close, the variance approval wait. The
// session id is never in the URL — every route on it derives the drawer from the acting cashier.
const billingSessionRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/billing/session",
  component: BillingSession,
});

// The back office (T16): refunds and their corrections, statement reconciliation, the day book
// and the GSTR-1 view — the `billing_manager` half of the module. Nav is COMPLETE at this route:
// counter, dues, session and office are every billing screen Plan 08 ships.
const billingOfficeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/billing/office",
  component: BillingOffice,
});

// PLAN 11c T5 / D8: the mode desk and the downtime kit screen — paths match `opsManifest`'s own
// menu entries (`kernel/ops/manifest.ts`) exactly, so a permission-gated menu link and this
// route never drift apart.
const opsModeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ops/mode",
  component: OpsMode,
});

const opsDowntimeKitRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/ops/downtime-kit",
  component: OpsDowntimeKit,
});

// PLAN 11e T6: the user-administration desk. Inside the shell, unlike `/change-password` — an
// administrator is an ordinary authenticated user with an extra permission, and the server decides
// whether they may act (`auth.users.manage`), not this route.
const adminUsersRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/admin/users",
  component: AdminUsers,
});

// #634 — attendance links. The server guards each route (`attendance.all.read` for the count and the
// unlinked list, `auth.users.manage` for suggestions and the hand link); the screen shows the tabs the
// viewer may use.
const attendanceLinksRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/attendance/links",
  component: AttendanceLinks,
});
// #1175 — the attendance register (`attendance.all.read`, guarded by the server on every route it reads).
const attendanceRegisterRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/attendance",
  component: AttendanceRegister,
});
// #1178 HR-0 — staff records (`hr.staff.read`; the server guards every route, acts need `hr.staff.manage`).
const hrStaffRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/hr/staff",
  component: HrStaff,
});
// #1181 HR-3 — the training register (`hr.staff.read`; the server guards every route, acts need `hr.staff.manage`).
const hrTrainingRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/hr/training",
  component: HrTraining,
});
// #1182 HR-4 — HR's correction requests (`hr.staff.manage`; reached from the HR tabs, no nav row).
const hrRequestsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/hr/requests",
  component: HrRequests,
});
// #1184 HR-6 — the case files (each kind behind its own permission; the server guards every route and every read).
const hrCasesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/hr/cases",
  component: HrCases,
});
// #1185 HR-7 — the occupational health register (the server guards every route with `hr.occhealth.manage`).
const hrOccHealthRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/hr/occhealth",
  component: HrOccHealth,
});
// #1236 HR-9 — the month's overtime and comp off (`attendance.all.read` and the role `hr_head` or `hr_payroll`, on the server).
const hrOvertimeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/hr/overtime",
  component: HrOvertime,
});
// #1182 HR-4 — a person's own HR record. NO NAV ROW: every signed-in person holds it; the header's "My HR" links it.
const myHrRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/me/hr",
  component: MyHr,
});

// STORES S1 (#1111) — the materials head's desk (`/stores`, 16:9) and a department's shelf on the phone. The
// server asks every shelf act at the shelf's department; the screens show what it allows.
// MEDICAL CAMPS (#1156, decision 0103) — the camps list and a camp's day (register, screen, doctor, pass, print, calls),
// phone first. `campsManifest.menu`'s one row.
const campsRoute = createRoute({ getParentRoute: () => authedRoute, path: "/camps", component: CampsHome });
const campDayRoute = createRoute({ getParentRoute: () => authedRoute, path: "/camps/$campId", component: CampDay });
const storesDeskRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/stores",
  // #1154 R2: Today for the materials head and the storekeeper; a department's shelves and links for everyone else.
  component: StoresHome,
});
// #1154 R2 — Stock: every Stores item, where it is; `?item=` opens its drawer (Today's "Running low" rows), `?q=` searches.
const storesStockRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/stores/stock",
  validateSearch: (s: Record<string, unknown>): { item?: string; q?: string } => ({
    ...(typeof s.item === "string" && s.item !== "" ? { item: s.item } : {}),
    ...((typeof s.q === "string" && s.q !== "") || typeof s.q === "number" ? { q: String(s.q) } : {}),
  }),
  component: StoresStock,
});
// #1154 (R1) — Setup: the masters' six lists moved off `/stores` (now the home), plus Add items in bulk. `?tab=` opens a
// list and `?q=` filters Items (an F8 item hit lands here with its code).
const storesSetupRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/stores/setup",
  validateSearch: (s: Record<string, unknown>): { tab?: string; q?: string } => ({
    ...(typeof s.tab === "string" && s.tab !== "" ? { tab: s.tab } : {}),
    // An all-digit code arrives parsed as a number; it is still the code that was typed.
    ...((typeof s.q === "string" && s.q !== "") || typeof s.q === "number" ? { q: String(s.q) } : {}),
  }),
  component: StoresSetup,
});
// #1164 (decision 0106) — "Add items in bulk": photos or any sheet, read by the agent, confirmed by a person; the
// storekeeper signs the opening count here too (`?batch=`, from their notice). Reached from `/stores` Items; no menu row.
const storesBulkRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/stores/bulk",
  validateSearch: (s: Record<string, unknown>): { batch?: string } => (typeof s.batch === "string" && s.batch !== "" ? { batch: s.batch } : {}),
  component: StoresBulk,
});
const storesShelfRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/stores/shelf/$shelfId",
  // Stores UX pass (walk finding 16): the materials head's "More than book" card opens the shelf's check.
  validateSearch: (search: Record<string, unknown>): { check?: 1 } => (search.check === 1 || search.check === "1" ? { check: 1 } : {}),
  component: function StoresShelfPage() {
    const { shelfId } = storesShelfRoute.useParams();
    return <StoresShelf shelfId={shelfId} />;
  },
});
// STORES S2a (#1112) — the HOD's Approve list, the store's To pick list and a ticket's timeline. No menu row:
// they are reached from the Now cards, the notices and `/stores`; the server asks each grant at the department.
// Stores UX pass (walk finding 6): a Now card links `?ticket=<id>` (the shelf's Arriving, `?transfer=<id>`); the
// screen brings that ticket to the top and marks it.
const storesTicketSearch = (search: Record<string, unknown>): { ticket?: string; transfer?: string } => ({
  ...(typeof search.ticket === "string" && search.ticket !== "" ? { ticket: search.ticket } : {}),
  ...(typeof search.transfer === "string" && search.transfer !== "" ? { transfer: search.transfer } : {}),
});
const storesApproveRoute = createRoute({ getParentRoute: () => authedRoute, path: "/stores/approve", validateSearch: storesTicketSearch, component: () => <StoresApprove /> });
const storesPickRoute = createRoute({ getParentRoute: () => authedRoute, path: "/stores/pick", validateSearch: storesTicketSearch, component: StoresPick });
// STORES S2b (#1112) — the department's Receive and the porter's card, both phone screens reached from the Now cards.
const storesReceiveRoute = createRoute({ getParentRoute: () => authedRoute, path: "/stores/receive", validateSearch: storesTicketSearch, component: StoresReceive });
const storesPorterRoute = createRoute({ getParentRoute: () => authedRoute, path: "/stores/porter", component: StoresPorter });
// STORES S2c (#1119) — the guard's Gate (phone) and the store's Passes; each grant is asked by the server.
const storesGateRoute = createRoute({ getParentRoute: () => authedRoute, path: "/stores/gate", component: StoresGate });
// #1154 (D5): an F8 gate-pass hit opens its pass (`?pass=<id>`).
const storesPassesRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/stores/passes",
  validateSearch: (s: Record<string, unknown>): { pass?: string } => (typeof s.pass === "string" && s.pass !== "" ? { pass: s.pass } : {}),
  component: StoresPasses,
});
const storesTowerRoute = createRoute({ getParentRoute: () => authedRoute, path: "/stores/tower", component: StoresTower });
// #1154 (R3): Requests (`?r=` opens one request's drawer), Receive goods and Counts — Stores places only.
const storesRequestsRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/stores/requests",
  validateSearch: (q: Record<string, unknown>): { r?: string } => (typeof q.r === "string" && q.r !== "" ? { r: q.r } : {}),
  component: StoresRequests,
});
// #1154 R5: `?po=` opens Receive goods with that order filled (Today's "Goods arriving" row).
const storesGoodsInRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/stores/receive-goods",
  validateSearch: (search: Record<string, unknown>): { po?: string } => (typeof search.po === "string" && search.po !== "" ? { po: search.po } : {}),
  component: StoresGoodsIn,
});
const storesCountsRoute = createRoute({ getParentRoute: () => authedRoute, path: "/stores/counts", component: StoresCounts });
// STORES S4a (#1114) — the asset passport: the desk (16:9), the phone passport (scan, `?code=` / `?unit=`), tag units
// after a GRN line (`?grnLineId=`), and the verification round (`?roundId=`). Each grant is asked by the server.
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const storesAssetsRoute = createRoute({ getParentRoute: () => authedRoute, path: "/stores/assets", component: StoresAssetList });
const storesAssetRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/stores/asset",
  validateSearch: (s: Record<string, unknown>): { code?: string; unit?: string } => ({ code: str(s.code), unit: str(s.unit) }),
  component: StoresAssetPassport,
});
const storesTagUnitsRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/stores/assets/tag",
  validateSearch: (s: Record<string, unknown>): { grnLineId?: string } => ({ grnLineId: str(s.grnLineId) }),
  component: StoresTagUnits,
});
const storesRoundRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/stores/assets/round",
  validateSearch: (s: Record<string, unknown>): { roundId?: string } => ({ roundId: str(s.roundId) }),
  component: StoresVerificationRound,
});
// STORES S5a (#1115) — the front of the buying desk; #1154 (R4, spec item 7) — BUYING AS ONE SCREEN: one line per purchase
// through seven steps, a drawer per purchase. Old links keep landing: `?pr=` opens that ask, `?award=` / `?po=` /
// `?exception=` the purchase (or the sheet) holding it, `?tab=` the view or chip it was (`?month=` for Budgets).
// Department-scoped holders reach it too, so its menu row also shows for a grant at ANY scope.
const storesBuyRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/stores/buy",
  // #1154 R2: `?item=` opens Ask to buy with that item filled (Stock's drawer).
  validateSearch: (s: Record<string, unknown>): { pr?: string; tab?: string; month?: string; award?: string; po?: string; exception?: string; view?: string; chip?: string; item?: string } => ({
    pr: str(s.pr), tab: str(s.tab), month: str(s.month), award: str(s.award), po: str(s.po), exception: str(s.exception), view: str(s.view), chip: str(s.chip), item: str(s.item),
  }),
  component: StoresBuy,
});
// STORES S5b (#1115) — the buying desk; #1154 (R4): its address forwards to the one Buying screen, carrying what a notice
// or a bookmark named — an award, a PO or a single-source request opens there in the drawer; a desk tab becomes its chip.
const BUYING_TAB_CHIP: Record<string, string> = { buyNow: "needsMe", grouping: "all", rfqs: "quotesOut", comparisons: "ready", awards: "needsMe", pos: "ordered" };
const storesBuyingRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/stores/buying",
  validateSearch: (s: Record<string, unknown>): { award?: string; po?: string; exception?: string; tab?: string } => ({
    award: str(s.award), po: str(s.po), exception: str(s.exception), tab: str(s.tab),
  }),
  beforeLoad: ({ search }) => {
    const chip = search.tab === undefined ? undefined : BUYING_TAB_CHIP[search.tab];
    throw redirect({ to: "/stores/buy", search: { award: search.award, po: search.po, exception: search.exception, chip } });
  },
});
// STORES S6a (#1116) — the paying desk (16:9: To book, Holds, Due, Runs, Payments, Exports) and, from a notice, the owner's
// phone sheet for one run (`?run=`) or one bill's hold cards (`?bill=`).
const storesPayRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/stores/pay",
  // S6c (#1116): `?flags=1`, the auditor's flags.
  validateSearch: (s: Record<string, unknown>): { run?: string; bill?: string; tab?: string; flags?: string } => ({ run: str(s.run), bill: str(s.bill), tab: str(s.tab), flags: s.flags === undefined || s.flags === "" ? undefined : String(s.flags) }),
  // #1154 (R10): the board's Paying desk; the desk by step (spec #1116's six tabs) is one of its views.
  component: StoresPayDesk,
});
// STORES S6a (#1116) — "Service to confirm": the department confirms a service month (or a term started) on the phone.
const storesServicesRoute = createRoute({ getParentRoute: () => authedRoute, path: "/stores/services", component: StoresServices });
// STORES S7 (#1117) — the planner's top-up (the in-charge's phone, opened by the "Running out" Now card / waiting line) and the
// materials head's par suggestions (16:9, opened from `/stores`). No menu rows: each is reached from its card or the desk.
const storesTopUpRoute = createRoute({ getParentRoute: () => authedRoute, path: "/stores/topup", component: StoresTopUp });
const storesParRoute = createRoute({ getParentRoute: () => authedRoute, path: "/stores/par", component: StoresParSuggestions });
// STORES S4b (#1114) — the committee's phone: the condemnations this person may sign (`?c=` puts one first).
const storesCondemnRoute = createRoute({
  getParentRoute: () => authedRoute, path: "/stores/condemn",
  validateSearch: (s: Record<string, unknown>): { c?: string } => ({ c: str(s.c) }),
  component: StoresCondemnSign,
});
const storesTicketRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/stores/tickets/$indentId",
  component: function StoresTicketPage() {
    const { indentId } = storesTicketRoute.useParams();
    return <StoresTicketTimeline indentId={indentId} />;
  },
});

/** GO-LIVE SCREENS — every workflow definition, its approvals and the approve / activate buttons. */
const adminWorkflowsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/admin/workflows",
  component: AdminWorkflows,
});

/**
 * PLAN 09 T3 / DD8 — card recognition. It is under `/counter/…` rather than `/billing/…` because
 * recognition DEPLOYS BEFORE the billing integration is armed: the counter has to be able to look a
 * card up, and the reconcile queue has to be cleared, while `MEMBER_BENEFITS_ENABLED` is still
 * false. A screen filed under the money path would have read as part of the lane it precedes.
 */
const counterInstrumentsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/counter/instruments",
  component: CounterInstruments,
});

/**
 * PLAN 09 T5 — the holder-book reconcile queue, beside recognition rather than under `/admin/…`
 * because it is COUNTER work: the person who clears it is the person who will be handed the card.
 */
const instrumentReconcileRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/counter/reconcile",
  component: InstrumentReconcile,
  // UX-AUDIT 2026-09-28 · BOARD — the screen wears the station shell, which owns the viewport.
  staticData: { fullViewport: true },
});

/**
 * PLAN 09 T7 — the receivables desk. It is under `/partners/…` rather than `/billing/…` because it
 * is not the hospital's own money: it is what a CHANNEL PARTNER owes us against referrals we made,
 * reconciled from that partner's statement. Filing it under the money path would put a screen whose
 * subject is a counterparty's arithmetic beside the screens that bill a patient.
 */
const partnerReceivablesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/partners/receivables",
  component: PartnerReceivables,
});

/**
 * PLAN 09 T8 — the channel P&L. Under `/partners/…` beside the receivables desk rather than under
 * `/billing/…`, for the same reason as its sibling: this is the hospital's OWN view of a channel
 * relationship, not a patient's bill.
 */
const partnerPnlRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/partners/pnl",
  component: PartnerPnl,
});

/**
 * ═══ PHASE 11i T9 — THREE FORWARDING ADDRESSES, FOR ONE RELEASE (§2b row 24) ═══
 *
 * Production has been serving `/counter/seat`, `/counter/seat/figures` and `/opd/vitals/bay` since
 * 2 September. The catch-up deploy deletes all three in one step. The desk PCs have them
 * bookmarked, the SPA is cached in those browsers, and the first thing a clerk does on the morning
 * after a deploy is click the bookmark they have clicked every morning — and get a blank screen
 * with no message, which reads as "the new version is broken".
 *
 * ═══ WHY THIS IS NOT THE SECOND NAME FD-9 AND FD-5 DELETED ═══
 *
 * Both rulings above are emphatic that a redirect leaves a second name for one screen, and they
 * are right about what they were refusing: `/counter/seat` and `/opd/vitals/bay` were second DOORS
 * — a nav row, a manifest entry, a menu label, a place the owner could arrive by mistake and
 * report the wrong screen as broken. That is what was deleted and it stays deleted.
 *
 * A forwarding address is not a door. These three carry no component, no nav row, no manifest
 * entry, no locale key and no permission of their own; nothing in the application links to them;
 * and the only way to arrive at one is to already know it, which is exactly the population this
 * exists for. **They are removed in the release after the laboratory's G6 closes** — the deletion
 * is a dated act, not an intention.
 *
 * ═══ THE QUERY STRING IS CARRIED, AND THAT IS THE WHOLE VALUE ═══
 *
 * A bookmark to `/counter/seat?patient=U00110012` that lands on a bare `/counter` has lost the
 * patient, which is worse than a blank page: the clerk now has to know what they lost. `search` is
 * passed through unchanged.
 *
 * They ARE counted by `caddyfile-parity.test.ts`'s SPA census, and correctly: a path the browser
 * requests is a path Caddy must serve as the SPA and must never proxy, which is the only question
 * that census asks. The count is raised there with the same reasoning.
 */
const legacySeatRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/counter/seat",
  beforeLoad: ({ search }) => { throw redirect({ to: "/counter", search }); },
});

const legacySeatFiguresRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/counter/seat/figures",
  beforeLoad: ({ search }) => { throw redirect({ to: "/counter/figures", search }); },
});

const legacyVitalsBayRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/opd/vitals/bay",
  beforeLoad: ({ search }) => { throw redirect({ to: "/opd/vitals", search }); },
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    loginRoute,
    familyRoute,
    canteenBedRoute,
    doorRoute,
    changePasswordRoute,
    authedRoute.addChildren([
      // #1178 — HR staff records, on its own line.
      hrStaffRoute,
      hrTrainingRoute,
      hrRequestsRoute,
      hrCasesRoute,
      hrOccHealthRoute,
      hrOvertimeRoute,
      myHrRoute,
      indexRoute, myDayRoute, staffReportsRoute, copilotHealthRoute, erDeskRoute, erBoardRoute, erTriageRoute, erPatientRoute, erMlcRoute, erBillRoute, erCodesRoute, erMciRoute, icuHallsRoute, icuStationRoute, icuBedRoute, icuChartRoute, icuMyBedsRoute, icuNightRoute, icuRequestsRoute, icuInchargeRoute, ipdBedsRoute, ipdAdmitRoute, ipdBillRoute, ipdBillDeskRoute, ipdTpaRoute, ipdFamilyCallbacksRoute, ipdRoundsRoute, ipdRoundPatientRoute, ipdMarRoute, ipdPharmacyRoute, ipdNarcoticsRoute, ipdHandoversRoute, ipdWardRoute, ipdWardAssignRoute, ipdWardCockpitRoute, ipdWardSafetyRoute, ipdMyShiftRoute, ipdDischargeRoute, ipdPassesRoute, passesScanRoute, crkFormularyRoute, opdDayReportRoute, counterDeskRoute, patientRoute, mergeRoute, approvalsRoute, myReachRoute, opdAdminRoute, opdAppointmentsRoute,
      opdDeskRoute, opdConsultRoute, opdConsultFocusRoute, opdScribeRoute, paperConsultsRoute, opdSetsRoute, opdDisplayRoute, billingRoute, billingDuesRoute,
      billingSessionRoute, billingOfficeRoute, opsModeRoute, opsDowntimeKitRoute, adminUsersRoute, attendanceLinksRoute, attendanceRegisterRoute, campsRoute, campDayRoute, storesDeskRoute, storesStockRoute, storesSetupRoute, storesBulkRoute, storesShelfRoute, storesApproveRoute, storesPickRoute, storesReceiveRoute, storesPorterRoute, storesGateRoute, storesPassesRoute, storesTowerRoute, storesAssetsRoute, storesAssetRoute, storesTagUnitsRoute, storesRoundRoute, storesCondemnRoute, storesBuyRoute, storesBuyingRoute, storesPayRoute, storesServicesRoute, storesTopUpRoute, storesParRoute, storesTicketRoute, storesRequestsRoute, storesGoodsInRoute, storesCountsRoute,
      // GO-LIVE SCREENS — +1, `/admin/workflows`. `caddyfile-parity.test.ts` pins the count.
      adminWorkflowsRoute,
      counterInstrumentsRoute, instrumentReconcileRoute, partnerReceivablesRoute, partnerPnlRoute,
      // FD-2 — 47 -> 46. `/counter/seat` is GONE, the seat serves `counterDeskRoute` above, and
      // `/counter/seat/figures` follows it to `/counter/figures`. `caddyfile-parity.test.ts` pins
      // the count and joins this task's Files list — the S11 rule this repository has now applied
      // to itself nine times.
      counterFiguresRoute,
      // FD-25 T0 — +1, `/registration`: the first of the three front-desk seats to come back after
      // FD-9 collapsed them into Desk One. `caddyfile-parity.test.ts` pins the count and joins this
      // task's Files list — the S11 rule this repository has now applied to itself ten times. The
      // number there was MEASURED against the merged tree, never predicted from this arithmetic.
      registrationRoute,
      // FD-25 — +1, `/appointment`: the last of FD-9's three deleted front-desk routes to come back,
      // and the one carrying the rebooking rail. `caddyfile-parity.test.ts` pins the count and joins
      // this task's Files list — MEASURED against the tree, never predicted from arithmetic.
      appointmentRoute,
      slipCaptureRoute,
      vitalsBayRoute,
      formularyAdminRoute,
      // PLAN 14 T9 — 25 -> 28. `caddyfile-parity.test.ts` pins the count and joins this task's
      // Files list, which is the S11 rule the repo has applied to itself four times.
      materialsItemsRoute, materialsVendorsRoute, materialsGrnRoute,
      // PLAN 15 T8 — 28 -> 32, the day-care spine. Four ROUTES and three NAV links: the cockpit is
      // per case. `caddyfile-parity.test.ts` pins the count and joins this task's Files list.
      otListRoute, otBookRoute, otCockpitRoute, otRecoveryRoute,
      // PLAN 17b T8 — 35 -> 39, the laboratory. FOUR routes and four NAV links: unlike the OT's
      // cockpit, every lab screen is a place a person stands all day, so each carries a menu entry.
      // `caddyfile-parity.test.ts` pins the count and joins this task's Files list, which is the
      // S11 rule this repository has now applied to itself six times.
      outsideTestsRoute,
      labDeskRoute, labCollectionRoute, labBenchRoute, labVerifyRoute,
      // PLAN 17c T5 — the fifth lab seat, the report centre (+1).
      labReportsRoute,
      labQuickRoute,
      // OWNER 2026-10-11 — the quick chain (+4).
      labCounterRoute, labQCollectRoute, labQBenchRoute, labQReportsRoute,
      labMetricsRoute,
      // #777 — Hospital numbers (+1); `/lab/metrics` above now forwards to it.
      hospitalNumbersRoute,
      // PLAN 18a T9 — 39 -> 44, imaging. FIVE routes and TWO nav links: the study console, the
      // report and the Form F are all reached from a study rather than browsed, and the Form F is
      // unlisted on purpose (see the route's own comment). `caddyfile-parity.test.ts` pins the
      // count and joins this task's Files list, the S11 rule applied for the seventh time.
      radiologyReceptionRoute, radiologyWorklistRoute, radiologyRoomRoute, radiologyReadingRoute, radiologyPortableRoute, radiologyDiaryRoute, radiologyReportsRoute, radiologyDisplayRoute, radiologySetupRoute, radiologyUsgRoute, radiologyStudyRoute, radiologyReportRoute, radiologyPrepRoute, radiologyHodRoute,
      pcpndtFormFRoute, radiationSafetyRoute,
      // PLAN 16c T5 — 45 -> 47, the pharmacy: the dispense counter and the sale-items admin. TWO routes
      // and two NAV links. `caddyfile-parity.test.ts` pins the count and joins this task's Files list.
      pharmacyCounterRoute, pharmacyDeskRoute, pharmacyDeskTicketRoute, pharmacyDisplayRoute, pharmacyAuthoriseRoute, pharmacyItemsRoute, pharmacyPharmacistsRoute, pharmacyReorderRoute, pharmacyOfficeRoute, pharmacyOfficeReportsRoute, pharmacyH1RegisterRoute, materialsCountsRoute, materialsTransfersRoute, pharmacyLeakageRoute,
      pharmacyRetailRoute, pharmacyRetailLicenceRoute, pharmacyDowntimeRoute,
      // PHASE 11i T9 — 50 -> 53, and every one of the three is a REDIRECT with no screen. They exist
      // because the catch-up deploy deletes three paths production has been serving since
      // 2 September and the desk PCs have them bookmarked. Removed in the release after the
      // laboratory's G6 closes. `caddyfile-parity.test.ts` pins the count and joins this task's
      // Files list — the S11 rule, applied to itself again.
      legacySeatRoute, legacySeatFiguresRoute, legacyVitalsBayRoute,
      // 20-U U5a — +1, `/roster/on-now`. `caddyfile-parity.test.ts` pins the count, read off the failing run.
      rosterOnNowRoute,
      // 20-U U5b — +1, `/roster/month`. `caddyfile-parity.test.ts` pins the count, read off the failing run.
      rosterMonthRoute,
      // 20-U U5c — +1, `/roster/my-duties`. `caddyfile-parity.test.ts` pins the count, read off the failing run.
      rosterMyDutiesRoute,
      // E2.2 — +1, `/roster/leave` (my leave). `caddyfile-parity.test.ts` pins the count.
      myLeaveRoute,
      // E0.1 TASK ENGINE — +2, `/tasks` and `/tasks/board`. `caddyfile-parity.test.ts` pins the count.
      myTasksRoute, tasksBoardRoute,
      // E1.7 BIO-MEDICAL WASTE — +3, `/bmw`, `/bmw/handle`, `/bmw/reports`. `caddyfile-parity.test.ts` pins the count.
      bmwBoardRoute, bmwHandleRoute, bmwReportsRoute,
      // E2.4 LINEN — +2, `/linen` and `/linen/handle`. `caddyfile-parity.test.ts` pins the count.
      linenBoardRoute, linenHandleRoute,
      // LD-1 (#978) — +3, `/linen/plant`, `/linen/store`, `/linen/rounds`.
      linenPlantRoute, linenStoreRoute, linenRoundsRoute, linenVendorRoute, linenUniformsRoute, linenSetupRoute,
      // E1.4 HOUSEKEEPING — +1, `/housekeeping`. `caddyfile-parity.test.ts` pins the count.
      housekeepingBoardRoute,
      // HK-1 (#973) — +2, `/housekeeping/rota` and `/housekeeping/setup`. `caddyfile-parity.test.ts` pins the count.
      housekeepingRotaRoute, housekeepingSetupRoute, housekeepingReportsRoute,
      // E1.5 MAINTENANCE — +1, `/maintenance`. `caddyfile-parity.test.ts` pins the count.
      maintenanceBoardRoute,
      // E1.6 TRANSPORT — +2, `/transport` and `/transport/request`.
      transportBoardRoute, transportRequestRoute,
      // E4.4 DIET — +3, `/diet/ward`, `/diet/kitchen`, `/diet/consults`. `caddyfile-parity.test.ts` pins the count.
      dietWardRoute, dietKitchenRoute, dietConsultsRoute,
      canteenTillRoute, canteenCloseRoute, canteenSetupRoute, canteenFinanceRoute,
      rosterEvidenceRoute,
      rosterAebasRoute,
      // DD-0 (#626) — +2, `/doctor-desk` and `/doctor-desk/briefs`. `caddyfile-parity.test.ts` pins the count.
      doctorDeskRoute,
      doctorDeskBriefsRoute,
      // DD-0.8 (#890) — +1, `/doctor-desk/opd`.
      doctorDeskOpdRoute,
      // DD-1 — +4, `/doctor-desk/unit`, `/doctor-desk/now`, `/doctor-desk/professor`, `/doctor-desk/ratings`.
      doctorDeskUnitRoute,
      doctorDeskNowRoute,
      doctorDeskProfessorRoute,
      doctorDeskRatingsRoute,
      // DD-report v0 — +1, `/doctor-desk/report`.
      doctorDeskReportRoute,
      // #962 — +2, `/doctor-desk/beds` and `/doctor-desk/round/$admissionId`. `caddyfile-parity.test.ts` pins the count.
      doctorDeskBedsRoute,
      doctorDeskRoundRoute,
    ]),
  ]),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
