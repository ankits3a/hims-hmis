import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { SubmitButton } from "../components/submit-button";
import { adminErrorCode, adminErrorMessage } from "../lib/admin-api";
import {
  changeHrJob, confirmHrStaff, getHrStaff, hrExitNow, hrHistory, recordHrNotice, setHrChecklistItem, setHrPin,
} from "../lib/hr-api";
import { CloseIcon } from "./admin-user-drawer";
import { HR_EXIT_NOW_REASONS, HR_GRADES, HR_NOTICE_REASONS, HR_TYPES, initials, istToday, showDate } from "./hr-staff-model";
import type { HrChecklistItemView, HrJobView, HrStaffRecord } from "../../../../packages/contracts/src/hr-staff";

type Act = "change" | "confirm" | "pin" | "notice" | "exitNow" | null;

/**
 * #1178 HR-0 — ONE PERSON, IN A DRAWER: Job, Contact, Links, Checklist and History, and the acts.
 * Every act answers the record as it now reads; the drawer redraws from that reply. A refusal renders
 * here, where the eye is. Without `hr.staff.manage` (`manage` false) there are no act buttons at all.
 */
export function HrStaffDrawer({ id, manage, onClose, onChanged }: {
  id: string; manage: boolean; onClose: () => void; onChanged: () => Promise<void>;
}): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const rec = useQuery({ queryKey: ["hr", "record", id], queryFn: () => getHrStaff(id) });
  const history = useQuery({ queryKey: ["hr", "history", id], queryFn: () => hrHistory(id) });
  const [act, setAct] = useState<Act>(null);
  const [error, setError] = useState<string | null>(null);

  /** Runs an act; on success the drawer shows the returned record and the list refreshes. */
  const run = async (fn: () => Promise<HrStaffRecord>): Promise<void> => {
    setError(null);
    try {
      const r = await fn();
      qc.setQueryData(["hr", "record", id], r);
      setAct(null);
      await onChanged();
    } catch (e) {
      const code = adminErrorCode(e);
      setError(code !== null && t(`hrStaff.error.${code}`, { defaultValue: "" }) !== "" ? t(`hrStaff.error.${code}`) : adminErrorMessage(e));
    }
  };

  const r = rec.data;
  const open = r !== undefined && r.status !== "left";
  return (
    <aside className="au-drawer wide" data-testid="hr-staff-drawer" aria-labelledby="hr-drawer-title"
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <div className="dh">
        <span className="au-av" style={{ background: "#2f6b57" }} aria-hidden="true">{r === undefined ? "" : initials(r.fullName)}</span>
        <div className="t">
          <h2 id="hr-drawer-title" className="nm" style={{ margin: 0 }}>{r?.fullName ?? t("app.loading")}</h2>
          {r !== undefined && <span className="mo" style={{ fontSize: 12.5, color: "var(--dim)" }}>{r.staffCode}</span>}
          {r !== undefined && <span className={`au-pill hr-${r.status}`} style={{ alignSelf: "flex-start", marginTop: 3 }}>{t(`hrStaff.statuses.${r.status}`)}</span>}
        </div>
        <button type="button" className="x" aria-label={t("hrStaff.close")} onClick={onClose}><CloseIcon /></button>
      </div>

      <div className="db">
        {rec.isError && <p role="alert" className="err">{adminErrorMessage(rec.error)}</p>}
        {r !== undefined && (
          <>
            <section data-testid="hr-section-job">
              <div className="shrow">
                <h3 className="sh">{t("hrStaff.section.job")}</h3>
                {manage && open && <button type="button" className="link" data-testid="hr-act-change" onClick={() => { setError(null); setAct("change"); }}>{t("hrStaff.act.change")}</button>}
                {manage && open && r.probationEndsOn !== null && r.confirmedOn === null && (
                  <button type="button" className="link" data-testid="hr-act-confirm" onClick={() => { setError(null); setAct("confirm"); }}>{t("hrStaff.act.confirm")}</button>
                )}
              </div>
              {r.job !== null && <JobLines job={r.job} />}
              {/* `nextJob` may be absent from an older server's reply: treat absent as none. */}
              {r.nextJob && (
                <p className="hint" data-testid="hr-next-job" style={{ margin: 0 }}>
                  {t("hrStaff.nextJob", { date: showDate(r.nextJob.effectiveFrom), what: jobWords(r.nextJob, t) })}
                </p>
              )}
              <KV k={t("hrStaff.joined")} v={showDate(r.joiningDate)} />
              {r.probationEndsOn !== null && <KV k={t("hrStaff.probationEnds")} v={showDate(r.probationEndsOn)} />}
              {r.confirmedOn !== null && <KV k={t("hrStaff.confirmedOn")} v={showDate(r.confirmedOn)} />}
              {r.contractEndsOn !== null && <KV k={t("hrStaff.contractEnds")} v={showDate(r.contractEndsOn)} />}
              {r.lastWorkingDay !== null && <KV k={t("hrStaff.lastWorkingDay")} v={showDate(r.lastWorkingDay)} />}
              {r.exitReason !== null && <KV k={t("hrStaff.exitReason")} v={t(`hrStaff.reasons.${r.exitReason}`)} />}
              {act === "change" && <ChangeForm onSubmit={(b) => run(() => changeHrJob(id, b))} onCancel={() => setAct(null)} />}
              {act === "confirm" && <DateForm label={t("hrStaff.confirmedOn")} testId="hr-confirm" onSubmit={(d) => run(() => confirmHrStaff(id, d))} onCancel={() => setAct(null)} />}
            </section>

            <section data-testid="hr-section-contact">
              <h3 className="sh">{t("hrStaff.section.contact")}</h3>
              {r.mobile !== null && <KV k={t("hrStaff.mobile")} v={r.mobile} />}
              {r.email !== null && <KV k={t("hrStaff.email")} v={r.email} />}
              {r.dateOfBirth !== null && <KV k={t("hrStaff.dateOfBirth")} v={showDate(r.dateOfBirth)} />}
              {r.gender !== null && <KV k={t("hrStaff.gender")} v={t(`hrStaff.genders.${r.gender}`)} />}
              {r.emergencyName !== null && <KV k={t("hrStaff.emergency")} v={[r.emergencyName, r.emergencyPhone].filter(Boolean).join(" · ")} />}
              {r.mobile === null && r.email === null && <p className="hint" style={{ margin: 0 }}>{t("hrStaff.noContact")}</p>}
            </section>

            <section data-testid="hr-section-links">
              <div className="shrow">
                <h3 className="sh">{t("hrStaff.section.links")}</h3>
                {manage && open && <button type="button" className="link" data-testid="hr-act-pin" onClick={() => { setError(null); setAct("pin"); }}>{t("hrStaff.act.setPin")}</button>}
              </div>
              <KV k={t("hrStaff.loginLabel")} v={r.links.login === null ? (r.needsLogin ? t("hrStaff.loginWaiting") : t("hrStaff.noLogin"))
                : `${r.links.login.username}${r.links.login.active ? "" : ` · ${t("hrStaff.loginClosed")}`}`} />
              <KV k={t("hrStaff.pinLabel")} v={r.links.attendancePin === null ? t("hrStaff.noPin")
                : `${r.links.attendancePin}${r.links.machine === null ? "" : ` · ${r.links.machine.name}`}`} />
              {r.suggestions.length > 0 && (
                <div data-testid="hr-suggestions" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <span className="hint">{t("hrStaff.suggestions")}</span>
                  {r.suggestions.map((s) => (
                    <div key={s.pin} className="rolecard">
                      <span className="t"><b>{s.name}</b><span>{t("hrStaff.pin", { pin: s.pin })}{s.dept === null ? "" : ` · ${s.dept}`}</span></span>
                      {manage && open && <SubmitButton plain type="button" className="sec sm" data-testid={`hr-use-pin-${s.pin}`} onClick={() => run(() => setHrPin(id, s.pin))}>{t("hrStaff.act.usePin")}</SubmitButton>}
                    </div>
                  ))}
                </div>
              )}
              {act === "pin" && <PinForm onSubmit={(pin) => run(() => setHrPin(id, pin))} onCancel={() => setAct(null)} />}
            </section>

            <section data-testid="hr-section-checklist">
              <h3 className="sh">{t("hrStaff.section.checklist")}</h3>
              {r.checklist.length === 0 && <p className="hint" style={{ margin: 0 }}>{t("hrStaff.noChecklist")}</p>}
              {(["exit", "joining"] as const).map((list) => {
                const items = r.checklist.filter((c) => c.list === list);
                if (items.length === 0) return null;
                return (
                  <div key={list} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span className="lbl">{t(`hrStaff.lists.${list}`)}</span>
                    {items.map((c) => <CheckItem key={c.itemKey} c={c} manage={manage} onSet={(status, note) => run(() => setHrChecklistItem(id, c.list, c.itemKey, { status, ...(note === "" ? {} : { note }) }))} />)}
                  </div>
                );
              })}
            </section>

            <section data-testid="hr-section-history">
              <h3 className="sh">{t("hrStaff.section.history")}</h3>
              {history.data === undefined ? <p className="hint" style={{ margin: 0 }}>{t("app.loading")}</p> : (
                <ol className="hr-history">
                  {history.data.items.map((h, i) => (
                    <li key={`${h.at}-${i}`}>
                      <b>{t(`hrStaff.history.${h.kind}`)}</b>
                      {h.effectiveFrom !== undefined && <span> · {t("hrStaff.from", { date: showDate(h.effectiveFrom) })}</span>}
                      {h.job !== undefined && h.kind === "job_changed" && <span> · {jobWords(h.job, t)}</span>}
                      <span className="hint"> — {h.who?.name ?? t("hrStaff.system")}, {new Date(h.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                      {h.why !== null && h.why !== "joined" && h.why !== "import" && <span className="hr-why">“{h.why}”</span>}
                    </li>
                  ))}
                </ol>
              )}
            </section>

            {act === "notice" && <ExitForm kind="notice" onSubmit={(b) => run(() => recordHrNotice(id, b))} onCancel={() => setAct(null)} />}
            {act === "exitNow" && <ExitForm kind="exitNow" onSubmit={(b) => run(() => hrExitNow(id, b))} onCancel={() => setAct(null)} />}
            {error !== null && <p role="alert" data-testid="hr-drawer-error" className="err">{error}</p>}
          </>
        )}
      </div>

      {manage && open && act === null && (
        <div className="df">
          <button type="button" className="sec" data-testid="hr-act-notice" onClick={() => { setError(null); setAct("notice"); }}>{t("hrStaff.act.notice")}</button>
          <button type="button" className="sec danger" data-testid="hr-act-exit-now" onClick={() => { setError(null); setAct("exitNow"); }}>{t("hrStaff.act.exitNow")}</button>
        </div>
      )}
    </aside>
  );
}

function KV({ k, v }: { k: string; v: string }): React.ReactElement {
  return <div className="kv"><span>{k}</span><span>{v}</span></div>;
}

type T = (key: string, opts?: Record<string, unknown>) => string;
function jobWords(j: HrJobView, t: T): string {
  return [j.designation, j.grade === null ? null : t(`hrStaff.grades.${j.grade}`), j.departmentName, t(`hrStaff.types.${j.employmentType}`)]
    .filter((x): x is string => x !== null && x !== "").join(" · ");
}

function JobLines({ job }: { job: HrJobView }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <>
      <KV k={t("hrStaff.type")} v={t(`hrStaff.types.${job.employmentType}`)} />
      {job.departmentName !== null && <KV k={t("hrStaff.department")} v={job.departmentName} />}
      {job.designation !== null && <KV k={t("hrStaff.designation")} v={job.designation} />}
      {job.grade !== null && <KV k={t("hrStaff.grade")} v={t(`hrStaff.grades.${job.grade}`)} />}
      {job.managerName !== null && <KV k={t("hrStaff.manager")} v={job.managerName} />}
    </>
  );
}

function CheckItem({ c, manage, onSet }: { c: HrChecklistItemView; manage: boolean; onSet: (s: "open" | "done" | "not_needed", note: string) => Promise<void> }): React.ReactElement {
  const { t } = useTranslation();
  const [note, setNote] = useState(c.note ?? "");
  return (
    <div className="hr-check" data-testid={`hr-check-${c.list}-${c.itemKey}`}>
      <label style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
        <input type="checkbox" checked={c.status === "done"} disabled={!manage}
          onChange={() => { void onSet(c.status === "done" ? "open" : "done", note); }} />
        <span>{t(`hrStaff.items.${c.itemKey}`)}</span>
        {c.status === "not_needed" && <span className="hint">· {t("hrStaff.notNeeded")}</span>}
      </label>
      {manage ? (
        <input className="in hr-note" aria-label={t("hrStaff.note")} placeholder={t("hrStaff.note")} value={note} maxLength={200}
          onChange={(e) => setNote(e.target.value)} onBlur={() => { if (note !== (c.note ?? "")) void onSet(c.status, note); }} />
      ) : c.note !== null && <span className="hint">{c.note}</span>}
    </div>
  );
}

function Buttons({ onCancel, label, danger = false, testId }: { onCancel: () => void; label: string; danger?: boolean; testId: string }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div style={{ display: "flex", gap: 8 }}>
      <button type="submit" className="pri" data-testid={testId} style={danger ? { background: "var(--red)", borderColor: "var(--red)" } : undefined}>{label}</button>
      <button type="button" className="sec" onClick={onCancel}>{t("hrStaff.cancel")}</button>
    </div>
  );
}

function DateForm({ label, testId, onSubmit, onCancel }: { label: string; testId: string; onSubmit: (d: string) => Promise<void>; onCancel: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const [d, setD] = useState(istToday());
  return (
    <form className="hr-form" onSubmit={(e) => { e.preventDefault(); void onSubmit(d); }}>
      <label className="lbl">{label}<input type="date" className="in" required value={d} onChange={(e) => setD(e.target.value)} /></label>
      <Buttons onCancel={onCancel} label={t("hrStaff.save")} testId={`${testId}-save`} />
    </form>
  );
}

function PinForm({ onSubmit, onCancel }: { onSubmit: (pin: string) => Promise<void>; onCancel: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const [pin, setPin] = useState("");
  return (
    <form className="hr-form" onSubmit={(e) => { e.preventDefault(); if (pin.trim() !== "") void onSubmit(pin.trim()); }}>
      <label className="lbl">{t("hrStaff.pinLabel")}<input className="in mo" data-testid="hr-pin-input" required value={pin} onChange={(e) => setPin(e.target.value)} /></label>
      <Buttons onCancel={onCancel} label={t("hrStaff.save")} testId="hr-pin-save" />
    </form>
  );
}

function ChangeForm({ onSubmit, onCancel }: { onSubmit: (b: Parameters<typeof changeHrJob>[1]) => Promise<void>; onCancel: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const [from, setFrom] = useState(istToday());
  const [reason, setReason] = useState("");
  const [designation, setDesignation] = useState("");
  const [grade, setGrade] = useState("");
  const [type, setType] = useState("");
  return (
    <form className="hr-form" data-testid="hr-change-form" onSubmit={(e) => {
      e.preventDefault();
      void onSubmit({
        effectiveFrom: from, reason: reason.trim(),
        ...(designation.trim() === "" ? {} : { designation: designation.trim() }),
        ...(grade === "" ? {} : { grade }),
        ...(type === "" ? {} : { employmentType: type as (typeof HR_TYPES)[number] }),
      });
    }}>
      <p className="hint" style={{ margin: 0 }}>{t("hrStaff.changeHint")}</p>
      <label className="lbl">{t("hrStaff.effectiveFrom")}<input type="date" className="in" required value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="lbl">{t("hrStaff.designation")}<input className="in" value={designation} onChange={(e) => setDesignation(e.target.value)} /></label>
      <label className="lbl">{t("hrStaff.grade")}
        <select className="in" value={grade} onChange={(e) => setGrade(e.target.value)}>
          <option value="">{t("hrStaff.unchanged")}</option>
          {HR_GRADES.map((g) => <option key={g} value={g}>{t(`hrStaff.grades.${g}`)}</option>)}
        </select>
      </label>
      <label className="lbl">{t("hrStaff.type")}
        <select className="in" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">{t("hrStaff.unchanged")}</option>
          {HR_TYPES.map((k) => <option key={k} value={k}>{t(`hrStaff.types.${k}`)}</option>)}
        </select>
      </label>
      <label className="lbl">{t("hrStaff.reason")}<input className="in" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <Buttons onCancel={onCancel} label={t("hrStaff.save")} testId="hr-change-save" />
    </form>
  );
}

/** Notice (a last working day and a reason category) or Exit now (death, dismissal, absconding — asks twice). */
function ExitForm({ kind, onSubmit, onCancel }: { kind: "notice" | "exitNow"; onSubmit: (b: { lastWorkingDay: string; exitReason: string }) => Promise<void>; onCancel: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const reasons = kind === "notice" ? HR_NOTICE_REASONS : HR_EXIT_NOW_REASONS;
  const [day, setDay] = useState(istToday());
  const [reason, setReason] = useState<string>(reasons[0]);
  const [sure, setSure] = useState(false);
  return (
    <form className="hr-form box" data-testid={`hr-${kind}-form`} onSubmit={(e) => {
      e.preventDefault();
      if (kind === "exitNow" && !sure) { setSure(true); return; }
      void onSubmit({ lastWorkingDay: day, exitReason: reason });
    }}>
      <h3 className="sh">{t(`hrStaff.act.${kind}`)}</h3>
      <p className="hint" style={{ margin: 0 }}>{t(`hrStaff.${kind}Hint`)}</p>
      <label className="lbl">{t("hrStaff.lastWorkingDay")}<input type="date" className="in" required value={day} max={kind === "exitNow" ? istToday() : undefined} onChange={(e) => setDay(e.target.value)} /></label>
      <label className="lbl">{t("hrStaff.exitReason")}
        <select className="in" value={reason} onChange={(e) => setReason(e.target.value)}>
          {reasons.map((k) => <option key={k} value={k}>{t(`hrStaff.reasons.${k}`)}</option>)}
        </select>
      </label>
      {sure && <p role="status" className="err" style={{ margin: 0 }}>{t("hrStaff.exitNowSure")}</p>}
      <Buttons onCancel={onCancel} danger={kind === "exitNow"} testId={`hr-${kind}-save`}
        label={kind === "exitNow" ? (sure ? t("hrStaff.exitNowConfirm") : t("hrStaff.act.exitNow")) : t("hrStaff.save")} />
    </form>
  );
}
