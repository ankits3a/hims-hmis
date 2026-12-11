import { useEffect, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PaperScreen } from "../components/paper-screen";
import { DeskModal } from "../components/desk-modal";
import { SubmitButton } from "../components/submit-button";
import { useAuth } from "../lib/auth";
import { adminErrorMessage } from "../lib/admin-api";
import { importHrStaff, listHrStaff } from "../lib/hr-api";
import type { HrListFilters } from "../lib/hr-api";
import { HrStaffDrawer } from "./hr-staff-drawer";
import { NewStaffDrawer } from "./hr-staff-new";
import { OpeningBalancesModal } from "./hr-leave";
import { HrTabs } from "./hr-training";
import { CHIP_TEST_ID, CREDENTIAL_CHIPS, HR_CHIPS, HR_STATUSES, HR_TYPES, PROBATION_WINDOW_DAYS, initials, showDate } from "./hr-staff-model";
import type { HrChip } from "./hr-staff-model";
import type { HrImportReply, HrStaffRow } from "../../../../packages/contracts/src/hr-staff";
import "./admin-users.css";
import "./hr-staff.css";

/**
 * #1178 HR-0 — STAFF: one record per person, in the Admin → Users pattern (a search box, filter chips,
 * a compact list, a side drawer, a "New staff" drawer).
 *
 * The SERVER filters: the search and every chip are query parameters of `GET /hr/staff`, so a chip shows
 * exactly what the server counts as, say, "probation ends within 30 days". Without `hr.staff.manage`
 * the screen reads only: no New, no Import, no actions in the drawer (the server refuses them anyway).
 */
const SEARCH_DELAY_MS = 200;

export function HrStaff(): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const manage = can("hr.staff.manage");
  const qc = useQueryClient();
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [status, setStatus] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [chips, setChips] = useState<ReadonlySet<HrChip>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setQ(typed), SEARCH_DELAY_MS);
    return () => clearTimeout(id);
  }, [typed]);

  const filters: HrListFilters = {
    q, type: type || undefined, status: status || undefined, departmentId: departmentId || undefined,
    needsLogin: chips.has("needsLogin"), noPin: chips.has("noPin"), toConfirm: chips.has("toConfirm"),
    probationDueDays: chips.has("probation") ? PROBATION_WINDOW_DAYS : undefined,
    credentials: CREDENTIAL_CHIPS.find((c) => chips.has(c)), privilegeReview: chips.has("reviewDue"),
    trainingOverdue: chips.has("trainingOverdue"),
  };
  const list = useQuery({ queryKey: ["hr", "staff", filters], queryFn: () => listHrStaff(filters), placeholderData: keepPreviousData });
  const rows = list.data?.rows ?? [];
  const departments = list.data?.departments ?? [];
  const refresh = async (): Promise<void> => { await qc.invalidateQueries({ queryKey: ["hr"] }); };
  const toggle = (c: HrChip): void => setChips((s) => {
    const n = new Set(s);
    if (n.has(c)) { n.delete(c); return n; }
    if ((CREDENTIAL_CHIPS as readonly HrChip[]).includes(c)) for (const o of CREDENTIAL_CHIPS) n.delete(o);
    n.add(c);
    return n;
  });

  return (
    <PaperScreen testId="hr-staff" style={{ padding: "18px 22px 18px", gap: 16 }}>
      <div className="au hr" style={{ display: "contents" }}>
        <div className="au-head">
          <h1>{t("hrStaff.heading")}</h1>
          <HrTabs current="staff" />
          {list.data !== undefined && <span className="au-count" data-testid="hr-staff-count">{t("hrStaff.count", { count: list.data.total })}</span>}
          <span className="au-grow" />
          {manage && <button type="button" className="sec" data-testid="hr-import-open" onClick={() => setImporting(true)}>{t("hrStaff.import.open")}</button>}
          {manage && <button type="button" className="sec" data-testid="hr-opening-open" onClick={() => setOpening(true)}>{t("hrLeave.opening.open")}</button>}
          {manage && (
            <button type="button" className="pri au-new" data-testid="hr-new-staff" onClick={() => { setOpenId(null); setCreating(true); }}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
              {t("hrStaff.newStaff")}
            </button>
          )}
        </div>

        <div className="au-find">
          <label className="sr-only" htmlFor="hr-q">{t("hrStaff.search")}</label>
          <div className="au-search">
            <input id="hr-q" className="au-bare" data-testid="hr-staff-search" type="search" autoComplete="off" autoFocus
              placeholder={t("hrStaff.search")} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </div>
          <label className="sr-only" htmlFor="hr-type">{t("hrStaff.type")}</label>
          <select id="hr-type" className="au-role-filter" data-testid="hr-filter-type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">{t("hrStaff.anyType")}</option>
            {HR_TYPES.map((k) => <option key={k} value={k}>{t(`hrStaff.types.${k}`)}</option>)}
          </select>
          <label className="sr-only" htmlFor="hr-dept">{t("hrStaff.department")}</label>
          <select id="hr-dept" className="au-role-filter" data-testid="hr-filter-department" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">{t("hrStaff.anyDepartment")}</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <label className="sr-only" htmlFor="hr-status">{t("hrStaff.status")}</label>
          <select id="hr-status" className="au-role-filter" data-testid="hr-filter-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t("hrStaff.anyStatus")}</option>
            {HR_STATUSES.map((k) => <option key={k} value={k}>{t(`hrStaff.statuses.${k}`)}</option>)}
          </select>
        </div>

        <div className="au-chips" role="group" aria-label={t("hrStaff.filters")}>
          {HR_CHIPS.map((c) => (
            <button key={c} type="button" className="au-chip" aria-pressed={chips.has(c)} data-testid={CHIP_TEST_ID[c]} onClick={() => toggle(c)}>
              {t(`hrStaff.chips.${c}`)}
            </button>
          ))}
        </div>

        <div className="au-list box">
          {list.isError ? (
            <p role="alert" className="hr-msg err">{adminErrorMessage(list.error)}</p>
          ) : list.data === undefined ? (
            <p className="hr-msg">{t("app.loading")}</p>
          ) : (
            <>
              <div className="hr-grid au-colhead">
                <span>{t("hrStaff.col.name")}</span>
                <span>{t("hrStaff.col.job")}</span>
                <span>{t("hrStaff.col.status")}</span>
                <span>{t("hrStaff.col.links")}</span>
              </div>
              <div className="au-rows" data-testid="hr-staff-rows">
                {rows.length === 0 && <p className="hr-msg">{t("hrStaff.noMatch")}</p>}
                {rows.map((r) => <StaffRow key={r.id} r={r} open={r.id === openId} onOpen={() => { setCreating(false); setOpenId(r.id); }} />)}
              </div>
              {list.data.total > rows.length && <div className="au-foot">{t("hrStaff.shown", { n: rows.length, total: list.data.total })}</div>}
            </>
          )}
        </div>
      </div>

      {openId !== null && !creating && (
        <HrStaffDrawer id={openId} manage={manage} departments={departments} onClose={() => setOpenId(null)} onChanged={refresh} />
      )}
      {creating && (
        <NewStaffDrawer departments={departments} onClose={() => setCreating(false)}
          onJoined={async (id) => { setCreating(false); await refresh(); setOpenId(id); }} />
      )}
      {manage && <ImportModal open={importing} onClose={() => setImporting(false)} onDone={refresh} />}
      {manage && <OpeningBalancesModal open={opening} onClose={() => setOpening(false)} />}
    </PaperScreen>
  );
}

function StaffRow({ r, open, onOpen }: { r: HrStaffRow; open: boolean; onOpen: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const job = [r.designation, r.departmentName].filter((x) => x !== null && x !== "").join(" · ");
  return (
    <div className={`hr-grid au-row${open ? " open" : ""}`} data-testid={`hr-staff-row-${r.id}`} onClick={onOpen}>
      <button type="button" className="au-who" onClick={(e) => { e.stopPropagation(); onOpen(); }} aria-label={t("hrStaff.open", { name: r.fullName })}>
        <span className="au-av" style={{ background: r.status === "left" ? "#9aa6a1" : "#2f6b57" }} aria-hidden="true">{initials(r.fullName)}</span>
        <span style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
          <span className="au-name">{r.fullName}</span>
          <span className="au-sub">{r.staffCode}{r.employmentType === null ? "" : ` · ${t(`hrStaff.types.${r.employmentType}`)}`}</span>
        </span>
      </button>
      <span className="hr-cell">{job}</span>
      <span className="hr-cell">
        <span className={`au-pill hr-${r.status}`}>{t(`hrStaff.statuses.${r.status}`)}</span>
        {r.status === "on_notice" && r.lastWorkingDay !== null && <span className="au-note">{t("hrStaff.lastDay", { date: showDate(r.lastWorkingDay) })}</span>}
      </span>
      <span className="hr-cell hr-links">
        <span className={r.hasLogin ? undefined : "dim"}>{r.hasLogin ? t("hrStaff.login") : r.needsLogin ? t("hrStaff.loginWaiting") : t("hrStaff.noLogin")}</span>
        <span className={r.attendancePin === null ? "dim" : undefined}>{r.attendancePin === null ? t("hrStaff.noPin") : t("hrStaff.pin", { pin: r.attendancePin })}</span>
      </span>
    </div>
  );
}

/** Import: always a dry run first — the counts and who would be added — then Apply. */
function ImportModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => Promise<void> }): React.ReactElement {
  const { t } = useTranslation();
  const [dry, setDry] = useState<HrImportReply | null>(null);
  const [created, setCreated] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = (): void => { setDry(null); setCreated(null); setError(null); onClose(); };
  return (
    <DeskModal open={open} onClose={close} titleId="hr-import-title" testId="hr-import" width={520} title={t("hrStaff.import.title")}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p style={{ margin: 0, fontSize: 13 }}>{t("hrStaff.import.why")}</p>
        {dry !== null && (
          <div data-testid="hr-import-counts" style={{ fontSize: 13 }}>
            <p style={{ margin: 0 }}>{t("hrStaff.import.counts", { total: dry.counts.total, logins: dry.counts.logins, machine: dry.counts.machineOnly, held: dry.counts.alreadyInHr })}</p>
            <ul className="hr-import-list">
              {dry.proposed.slice(0, 50).map((p) => <li key={`${p.userId ?? ""}-${p.pin ?? ""}`}>{p.fullName} · {p.staffCode}{p.departmentName === null ? "" : ` · ${p.departmentName}`}</li>)}
            </ul>
          </div>
        )}
        {created !== null && <p role="status" style={{ margin: 0, fontWeight: 600, color: "var(--green)" }}>{t("hrStaff.import.done", { count: created })}</p>}
        {error !== null && <p role="alert" className="hr-msg err">{error}</p>}
        <div style={{ display: "flex", gap: 8 }}>
          <SubmitButton plain type="button" className={dry === null ? "pri" : "sec"} data-testid="hr-import-dry"
            onClick={async () => { setError(null); setCreated(null); try { setDry(await importHrStaff(true)); } catch (e) { setError(adminErrorMessage(e)); } }}>
            {t("hrStaff.import.dryRun")}
          </SubmitButton>
          {dry !== null && dry.counts.total > 0 && created === null && (
            <SubmitButton plain type="button" className="pri" data-testid="hr-import-apply"
              onClick={async () => { setError(null); try { setCreated((await importHrStaff(false)).created); await onDone(); } catch (e) { setError(adminErrorMessage(e)); } }}>
              {t("hrStaff.import.apply", { count: dry.counts.total })}
            </SubmitButton>
          )}
          <button type="button" className="sec" onClick={close}>{t("hrStaff.close")}</button>
        </div>
      </div>
    </DeskModal>
  );
}
