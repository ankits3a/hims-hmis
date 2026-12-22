import { useTranslation } from "react-i18next";
import { ImagingFrame } from "../components/radiology/imaging-frame";
import type { FramePaletteEntry, FrameStation, ImagingFlowStep, ImagingWorkspace } from "../components/radiology/imaging-frame";
import type { StationLink, StationStat } from "../components/station/station-shell";

/**
 * PLAN 18-S RS1 — THE IMAGING DEPARTMENT'S SCREENS share the station shell the lab built (17-F F1).
 *
 * The board (`docs/design/2026-09-28-radiology-stations/`) draws ten stations. The code today has
 * three screens a person can browse to — the desk, the worklist and radiation safety — so those are
 * the three the switch offers; the study console and the report are reached FROM the worklist and
 * sit inside that station. Later phases add the rest (RS3 onward) by adding a row here and a route.
 *
 * **No behaviour changed**: every section, control and refusal of 18a / 18c is the one it shipped,
 * moved into a column, not rewritten.
 *
 * #1087 (IM8) — FEWER STATIONS PER SEAT. Thirteen became nine: the worklist duplicated the desk queue, the
 * room list and the reading list, so it left (its address sends each person to their own list); the diary
 * is a header view of the Desk and the portable round one of Rooms; the hall display is a television, so it
 * keeps its menu entry for the kiosk and the Desk links to it. Reception works Desk and Hand-over; a
 * radiographer or nurse Prep and Rooms; a radiologist Reading.
 *
 * #1224 (U1) — the stations wear Desk One's frame (`components/radiology/imaging-frame.tsx`), not the
 * station shell: three workspaces plus Admin in the header, the views as chips over the list, the copilot
 * in the bottom dock (ruling 0111). The props below are the ones the stations already passed.
 *
 * The body wears `data-seat="radiology"`; `styles.css` scopes the paper / pine tokens to it the same
 * way it scopes the lab's, so the shadcn controls inside keep the board's values and nothing outside
 * the department turns green.
 */

/**
 * `worklist` is no longer in the switch (#1087). The key stays for the three 18a screens that still render
 * on it when mounted directly (the worklist, study and report components); no route mounts them now.
 */
export type RadiologyStationKey = "desk" | "reports" | "worklist" | "room" | "read" | "usg" | "safety" | "setup" | "prep" | "hod";

/** The browsable stations, their routes and the grant each is reached by — the same pairs as `router.tsx`'s NAV. */
export const RADIOLOGY_STATIONS: readonly (Omit<StationLink, "label"> & { key: RadiologyStationKey; labelKey: string })[] = [
  /** The counter and (#1087) the diary as header views, with a link that opens the hall display. */
  { key: "desk", to: "/radiology/reception", labelKey: "nav.radiologyReception", permission: "radiology.schedule" },
  /** 18-S RS9 — report hand-over: the release register, film/CD, the named collector. */
  { key: "reports", to: "/radiology/reports", labelKey: "nav.radiologyReports", permission: "radiology.schedule" },
  /** 18-S RS5 — the prep & safety bay: the gates the check-in opened, contrast and the reaction. */
  { key: "prep", to: "/radiology/prep", labelKey: "nav.radiologyPrep", permission: "radiology.gates.satisfy" },
  /** 18-S RS6 — the modality rooms: console, (#1087) portable round, dose log, rejects & repeats, downtime (header views). */
  { key: "room", to: "/radiology/room", labelKey: "nav.radiologyRoom", permission: "radiology.acquire" },
  /** 18-S RS8a — the reading room: the radiologist's urgency-sorted list, the report workspace, (#1087) the override asks. */
  { key: "read", to: "/radiology/read", labelKey: "nav.radiologyReading", permission: "radiology.reports.write" },
  /** 18-S RS7 — the sonologist's room, the Form F register, the §19 registration, the monthly return. */
  { key: "usg", to: "/radiology/usg", labelKey: "nav.radiologyUsg", permission: "pcpndt.form_f.write" },
  { key: "safety", to: "/radiology/radiation-safety", labelKey: "nav.radiationSafety", permission: "aerb.registers.read" },
  /** 18-S RS4 — machines, books and prices. Its three views sit in the header (`views`). */
  { key: "setup", to: "/radiology/setup", labelKey: "nav.radiologySetup", permission: "radiology.devices.manage" },
  /** 18-S RS10 — the Supervisor & HOD: floor, escalations, approvals, quality, equipment, roster, money, access log. */
  { key: "hod", to: "/radiology/hod", labelKey: "nav.radiologyHod", permission: "radiology.definitions.manage" },
];

/** #1224 — each station's workspace (ruling 0111) and its step on the rail's flow strip. */
export const STATION_WORKSPACE: Record<RadiologyStationKey, ImagingWorkspace> = {
  desk: "front", reports: "front", prep: "scan", room: "scan", usg: "scan", worklist: "scan", read: "report",
  setup: "admin", safety: "admin", hod: "admin",
};
export const STATION_FLOW: Partial<Record<RadiologyStationKey, ImagingFlowStep>> = {
  desk: "desk", prep: "prep", room: "scan", usg: "scan", worklist: "scan", read: "read", reports: "handed",
};

/**
 * #1224 D3 — every view a station shows as a chip, as an F8 entry: the same address the chip goes to, the
 * grant the chip itself asks for (the station's when it asks none). The radiation-safety registers are tabs
 * with no address of their own, so F8 offers that station and not its tabs.
 */
type ViewRow = { station: RadiologyStationKey; view: string; labelKey: string; search: Record<string, string>; permission?: string };
const v = (station: RadiologyStationKey, view: string, labelKey: string, isDefault: boolean, permission?: string): ViewRow =>
  ({ station, view, labelKey, search: isDefault ? {} : { view }, permission });
export const RADIOLOGY_VIEWS: readonly ViewRow[] = [
  v("desk", "counter", "radiology.desk.views.counter", true),
  v("desk", "diary", "radiology.desk.views.diary", false),
  ...["console", "portable", "ir", "dose", "rejects", "downtime", "unmatched"].map((k) => v("room", k, `radiology.room.views.${k}`, k === "console")),
  v("read", "list", "radiology.read.viewList", true),
  v("read", "criticals", "radiology.frame.view.criticals", false, "radiology.criticals.ack"),
  v("read", "asks", "radiology.frame.view.asks", false, "radiology.gates.override"),
  v("read", "followups", "radiology.read.view.followups", false),
  v("read", "peer", "radiology.read.view.peer", false, "radiology.reports.amend"),
  v("read", "tele", "radiology.read.view.tele", false, "radiology.reports.amend"),
  v("usg", "room", "radiology.usg.views.room", true, "pcpndt.form_f.write"),
  v("usg", "formf", "radiology.usg.views.formf", false, "pcpndt.form_f.read"),
  v("usg", "register", "radiology.usg.views.register", false, "pcpndt.registrations.read"),
  v("usg", "monthly", "radiology.usg.views.monthly", false, "pcpndt.registrations.read"),
  ...["machines", "books", "prices"].map((k) => v("setup", k, `radiology.setup.views.${k}`, k === "machines")),
  ...["floor", "escalations", "approvals", "quality", "equipment", "roster", "money", "audit"].map((k) => v("hod", k, `radiology.hod.views.${k}`, k === "floor")),
];

export function RadiologyStation({
  station, title, place, stats, lane, list, inHand, onPutDown, flowStep, clocks, clocksSummary, clocksAlert, lateCount, views, copilot, children,
}: {
  /** The station's own views: chips over the list, and entries in F8 (#1224). */
  views?: React.ReactNode;
  station: RadiologyStationKey;
  title: string;
  place: string;
  /** The station's figures: the first three are the header's pills; all of them sit in the rail while nobody is in hand. */
  stats: StationStat[];
  /** The rail under the station's day: the patient (or study, run, escalation) in hand. */
  lane?: React.ReactNode;
  /** The station's one list, in the centre while nobody is in hand. */
  list?: React.ReactNode;
  /** Kept for the stations that pass it; the frame has no folded list (#1224 supersedes #1082 D13). */
  listSummary?: React.ReactNode;
  inHand?: boolean;
  /** Puts the one in hand down (Esc, "Back to list"). Without it the list stays under the step. */
  onPutDown?: () => void;
  /** The rail's flow strip step; defaults to the station's own (`STATION_FLOW`). */
  flowStep?: ImagingFlowStep;
  /** Kept for the stations that pass it; the frame has no list drawer to close. */
  closeListOn?: string | null;
  /** The clocks: the late list behind the header's "N late" pill. */
  clocks?: React.ReactNode;
  clocksSummary?: React.ReactNode;
  clocksAlert?: boolean;
  /** The number on the "late" pill: the clocks that have run out. */
  lateCount?: number;
  /** #1082 — the copilot (`components/radiology/imaging-copilot.tsx`), in the bottom dock (#1224 D5). */
  copilot?: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  const { t } = useTranslation();
  const stations: FrameStation[] = RADIOLOGY_STATIONS.map((s) => ({
    key: s.key, to: s.to, permission: s.permission, label: t(s.labelKey), workspace: STATION_WORKSPACE[s.key],
  }));
  const paletteEntries: FramePaletteEntry[] = RADIOLOGY_STATIONS.flatMap((s) => [
    { station: s.key, view: null, label: t(s.labelKey), to: s.to, search: {}, permission: s.permission },
    ...RADIOLOGY_VIEWS.filter((r) => r.station === s.key).map((r) => ({
      station: s.key, view: r.view, label: `${t(s.labelKey)} · ${t(r.labelKey)}`, to: s.to, search: r.search, permission: r.permission ?? s.permission,
    })),
  ]);
  return (
    <ImagingFrame
      station={station}
      workspace={STATION_WORKSPACE[station]}
      stations={stations}
      paletteEntries={paletteEntries}
      title={title}
      place={place}
      stats={stats}
      lane={lane}
      list={list}
      inHand={inHand}
      onPutDown={onPutDown}
      flowStep={flowStep ?? STATION_FLOW[station]}
      views={views}
      clocks={clocks}
      clocksSummary={clocksSummary}
      clocksAlert={clocksAlert}
      lateCount={lateCount}
      copilot={copilot}
    >
      {children}
    </ImagingFrame>
  );
}
