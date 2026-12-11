import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PaperScreen } from "../components/paper-screen";
import { useAuth } from "../lib/auth";
import { adminErrorCode, adminErrorMessage } from "../lib/admin-api";
import { dateLocale } from "../lib/date-locale";
import { occHealthDue, occHealthRegister, recordHealthCheck, recordHepbDose, recordTitre, updateExposure } from "../lib/hr-occhealth-api";
import { HrTabs } from "./hr-training";
import { istToday } from "./hr-staff-model";
import { HR_CHECK_OUTCOMES, HR_HEPB_DOSES } from "../../../../packages/contracts/src/hr-occhealth";
import type {
  HrCheckOutcome, HrExposureUpdateBody, HrExposureView, HrHepbDose, HrOccHealthRegister, HrOccPerson,
} from "../../../../packages/contracts/src/hr-occhealth";
import "./admin-users.css";
import "./hr-staff.css";

/**
 * ═══ #1185 HR-7 — THE OCCUPATIONAL HEALTH REGISTER (`/hr/occhealth`) ═══
 *
 * The staff health doctor's alone (`hr.occhealth.manage`): any other login sees one sentence and nothing is
 * fetched. The four due lists (next hepatitis B dose, titre, exposure follow-ups, overdue health checks), then
 * one person's register, where the doctor records a dose, a titre, an exposure's PEP start, source and
 * follow-ups, and a health check. Every status and due date is the server's; nothing here reads the clock but
 * the forms' default date.
 */
export const OCCHEALTH_PERMISSION = "hr.occhealth.manage";
type T = ReturnType<typeof useTranslation>["t"];

/** "1 December 2026": the month named, in the reader's language. */
function longDate(d: string | null | undefined): string {
  if (d === null || d === undefined || d === "") return "";
  return new Date(`${d}T00:00:00Z`).toLocaleDateString(dateLocale(undefined, "en-GB"), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
/** An instant as IST date and time, "18 September 2026, 10:00". */
function istDateTime(iso: string | null): string {
  if (iso === null) return "";
  return new Date(iso).toLocaleString(dateLocale(undefined, "en-GB"), {
    day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata",
  });
}
/** `2026-09-18T11:30` typed in a datetime-local box is IST wall-clock time: send it as that instant. */
function istInstant(local: string): string {
  return new Date(`${local}:00+05:30`).toISOString();
}

function useErrorText(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    const code = adminErrorCode(e);
    return code !== null && t(`hrOccHealth.error.${code}`, { defaultValue: "" }) !== "" ? t(`hrOccHealth.error.${code}`) : adminErrorMessage(e);
  };
}

const who = (p: HrOccPerson): string => `${p.fullName} · ${p.staffCode}${p.departmentName !== null ? ` · ${p.departmentName}` : ""}`;

export function HrOccHealth(): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const allowed = can(OCCHEALTH_PERMISSION);
  const [openId, setOpenId] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const due = useQuery({ queryKey: ["hr", "occhealth", "due"], queryFn: occHealthDue, enabled: allowed });
  const d = due.data;

  const seen = new Set<string>();
  /** The person's name opens their register; the first time a person is listed the button carries `hr-occhealth-open-<id>`. */
  const opener = (p: HrOccPerson): React.ReactElement => {
    const first = !seen.has(p.staffId);
    seen.add(p.staffId);
    return (
      <button type="button" className="au-chip" {...(first ? { "data-testid": `hr-occhealth-open-${p.staffId}` } : {})} onClick={() => setOpenId(p.staffId)}>
        {who(p)}
      </button>
    );
  };
  const q = find.trim().toLowerCase();
  const found = q === "" ? [] : (d?.people ?? []).filter((p) => p.fullName.toLowerCase().includes(q) || p.staffCode.toLowerCase().includes(q)).slice(0, 20);

  return (
    <PaperScreen testId="hr-occhealth" style={{ padding: "18px 22px 18px", gap: 16 }}>
      <div className="au hr" style={{ display: "contents" }}>
        <div className="au-head">
          <h1>{t("hrOccHealth.heading")}</h1>
          <HrTabs current="occhealth" />
        </div>
        {!allowed && <p className="hr-msg" data-testid="hr-occhealth-forbidden">{t("hrOccHealth.forbidden")}</p>}
        {allowed && due.isError && <p role="alert" className="hr-msg err">{adminErrorMessage(due.error)}</p>}
        {allowed && !due.isError && d === undefined && <p className="hr-msg">{t("app.loading")}</p>}
        {allowed && d !== undefined && (
          <>
            {openId !== null && <Register staffId={openId} onClose={() => setOpenId(null)} />}
            <div className="box" style={{ padding: "10px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>{t("hrOccHealth.find")}
                <input data-testid="hr-occhealth-find" value={find} placeholder={t("hrOccHealth.findHint")} onChange={(e) => setFind(e.target.value)} />
              </label>
              {found.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {found.map((p) => (
                    <button key={p.staffId} type="button" className="au-chip" data-testid={`hr-occhealth-found-${p.staffId}`} onClick={() => { setOpenId(p.staffId); setFind(""); }}>
                      {who(p)}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <DueList title={t("hrOccHealth.list.hepb")} empty={t("hrOccHealth.list.none")}
              rows={d.hepbDue.map((r) => (
                <div key={`h-${r.staffId}`} className="au-row" data-testid={`hr-occhealth-hepb-due-${r.staffId}`} style={rowStyle}>
                  {opener(r)}<span>{t("hrOccHealth.doseDue", { dose: t(`hrOccHealth.dose.${r.dose}`), date: longDate(r.dueOn) })}</span>
                </div>
              ))} />
            <DueList title={t("hrOccHealth.list.titre")} empty={t("hrOccHealth.list.none")}
              rows={d.titreDue.map((r) => (
                <div key={`t-${r.staffId}`} className="au-row" data-testid={`hr-occhealth-titre-due-${r.staffId}`} style={rowStyle}>
                  {opener(r)}<span>{t("hrOccHealth.dueOn", { date: longDate(r.dueOn) })}</span>
                </div>
              ))} />
            <DueList title={t("hrOccHealth.list.followUps")} empty={t("hrOccHealth.list.none")}
              rows={d.exposureFollowUpsDue.map((r) => (
                <div key={`f-${r.exposureId}-${r.followUp}`} className="au-row" data-testid={`hr-occhealth-fu-due-${r.exposureId}-${r.followUp}`} style={rowStyle}>
                  {opener(r)}<span>{t(`hrOccHealth.followUp.${r.followUp}`)} · {t("hrOccHealth.dueOn", { date: longDate(r.dueOn) })}</span>
                </div>
              ))} />
            <DueList title={t("hrOccHealth.list.checks")} empty={t("hrOccHealth.list.none")}
              rows={d.checksOverdue.map((r) => (
                <div key={`c-${r.staffId}`} className="au-row" data-testid={`hr-occhealth-check-overdue-${r.staffId}`} style={rowStyle}>
                  {opener(r)}<span>{t("hrOccHealth.dueOn", { date: longDate(r.dueOn) })}</span>
                </div>
              ))} />
          </>
        )}
      </div>
    </PaperScreen>
  );
}

const rowStyle: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: 12, alignItems: "baseline", padding: "8px 14px" };

function DueList({ title, empty, rows }: { title: string; empty: string; rows: React.ReactElement[] }): React.ReactElement {
  return (
    <section className="au-list box">
      <h2 style={{ fontSize: 15, margin: "10px 14px 4px" }}>{title}</h2>
      <div className="au-rows">{rows.length === 0 ? <p className="hr-msg">{empty}</p> : rows}</div>
    </section>
  );
}

function Register({ staffId, onClose }: { staffId: string; onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = ["hr", "occhealth", "staff", staffId];
  const view = useQuery({ queryKey: key, queryFn: () => occHealthRegister(staffId) });
  const done = (r: HrOccHealthRegister): void => {
    qc.setQueryData(key, r);
    void qc.invalidateQueries({ queryKey: ["hr", "occhealth", "due"] });
  };
  const r = view.data;
  return (
    <section className="box" data-testid="hr-occhealth-person" style={{ display: "flex", flexDirection: "column", gap: 12, padding: "12px 14px" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
        <b>{r !== undefined ? who(r) : t("app.loading")}</b>
        <span className="au-grow" style={{ flex: 1 }} />
        <button type="button" className="sec" onClick={onClose}>{t("hrOccHealth.close")}</button>
      </div>
      {view.isError && <p role="alert" className="hr-msg err">{adminErrorMessage(view.error)}</p>}
      {r !== undefined && (
        <>
          <HepB r={r} t={t} onDone={done} />
          <Exposures r={r} onDone={done} />
          <Checks r={r} onDone={done} />
        </>
      )}
    </section>
  );
}

function HepB({ r, t, onDone }: { r: HrOccHealthRegister; t: T; onDone: (r: HrOccHealthRegister) => void }): React.ReactElement {
  const errorText = useErrorText();
  const [dose, setDose] = useState<HrHepbDose>("1");
  const [givenOn, setGivenOn] = useState(istToday());
  const [value, setValue] = useState("");
  const [testedOn, setTestedOn] = useState(istToday());
  const [error, setError] = useState<string | null>(null);
  const addDose = useMutation({
    mutationFn: () => recordHepbDose(r.staffId, { dose, givenOn }),
    onSuccess: (x) => { setError(null); onDone(x); }, onError: (e) => setError(errorText(e)),
  });
  const addTitre = useMutation({
    mutationFn: () => recordTitre(r.staffId, { valueMiu: Number(value), testedOn }),
    onSuccess: (x) => { setError(null); setValue(""); onDone(x); }, onError: (e) => setError(errorText(e)),
  });
  const h = r.hepb;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <h3 style={{ fontSize: 14, margin: 0 }}>{t("hrOccHealth.hepbTitle")}</h3>
      <p data-testid="hr-occhealth-hepb-status" style={{ margin: 0 }}>
        <b>{t(`hrOccHealth.hepb.${h.status}`)}</b>{h.nextDueOn !== null && <> · {t("hrOccHealth.dueOn", { date: longDate(h.nextDueOn) })}</>}
      </p>
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {h.schedule.map((s) => (
          <li key={s.dose}>{t(`hrOccHealth.dose.${s.dose}`)}: {s.givenOn !== null ? t("hrOccHealth.givenOn", { date: longDate(s.givenOn) }) : s.dueOn !== null ? t("hrOccHealth.dueOn", { date: longDate(s.dueOn) }) : "—"}</li>
        ))}
        {h.doses.filter((x) => x.dose === "booster").map((x) => <li key={x.id}>{t("hrOccHealth.dose.booster")}: {t("hrOccHealth.givenOn", { date: longDate(x.givenOn) })}</li>)}
        {h.titres.map((x) => <li key={x.id}>{t("hrOccHealth.titreLine", { value: x.valueMiu, date: longDate(x.testedOn) })}</li>)}
      </ul>
      <form style={formStyle} onSubmit={(e) => { e.preventDefault(); addDose.mutate(); }}>
        <label style={labelStyle}>{t("hrOccHealth.doseLabel")}
          <select data-testid="hr-occhealth-dose-select" value={dose} onChange={(e) => setDose(e.target.value as HrHepbDose)}>
            {HR_HEPB_DOSES.map((x) => <option key={x} value={x}>{t(`hrOccHealth.dose.${x}`)}</option>)}
          </select>
        </label>
        <label style={labelStyle}>{t("hrOccHealth.dateGiven")}
          <input type="date" data-testid="hr-occhealth-dose-date" value={givenOn} max={istToday()} onChange={(e) => setGivenOn(e.target.value)} />
        </label>
        <button type="submit" className="pri" data-testid="hr-occhealth-dose-save" disabled={givenOn === "" || addDose.isPending}>{t("hrOccHealth.recordDose")}</button>
      </form>
      <form style={formStyle} onSubmit={(e) => { e.preventDefault(); addTitre.mutate(); }}>
        <label style={labelStyle}>{t("hrOccHealth.titreValue")}
          <input type="number" min={0} step="0.01" data-testid="hr-occhealth-titre-value" value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
        <label style={labelStyle}>{t("hrOccHealth.dateTested")}
          <input type="date" data-testid="hr-occhealth-titre-date" value={testedOn} max={istToday()} onChange={(e) => setTestedOn(e.target.value)} />
        </label>
        <button type="submit" className="pri" data-testid="hr-occhealth-titre-save" disabled={value === "" || testedOn === "" || addTitre.isPending}>{t("hrOccHealth.recordTitre")}</button>
      </form>
      {error !== null && <p role="alert" className="hr-msg err" style={{ padding: 0 }}>{error}</p>}
    </div>
  );
}

const formStyle: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" };
const labelStyle: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 4, fontSize: 13 };

function Exposures({ r, onDone }: { r: HrOccHealthRegister; onDone: (r: HrOccHealthRegister) => void }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <h3 style={{ fontSize: 14, margin: 0 }}>{t("hrOccHealth.exposuresTitle")}</h3>
      {r.exposures.length === 0 && <p className="hr-msg" style={{ padding: 0 }}>{t("hrOccHealth.noExposures")}</p>}
      {r.exposures.map((e) => <Exposure key={e.id} e={e} onDone={onDone} />)}
    </div>
  );
}

function Exposure({ e, onDone }: { e: HrExposureView; onDone: (r: HrOccHealthRegister) => void }): React.ReactElement {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const [pepAt, setPepAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fuDates, setFuDates] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: (body: HrExposureUpdateBody) => updateExposure(e.id, body),
    onSuccess: (x) => { setError(null); onDone(x); }, onError: (err) => setError(errorText(err)),
  });
  const FU_FIELD = { "6w": "fu6wDoneOn", "3m": "fu3mDoneOn", "6m": "fu6mDoneOn" } as const;
  return (
    <div className="box" data-testid={`hr-occhealth-exposure-${e.id}`} style={{ display: "flex", flexDirection: "column", gap: 6, padding: "8px 12px" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        <b>{t(`hrOccHealth.kind.${e.kind}`)}</b>
        <span>{istDateTime(e.occurredAt)}</span>
        <span>{e.pepBand === null ? t("hrOccHealth.pepNotStarted") : t("hrOccHealth.pepStarted", { band: t(`hrOccHealth.pepBand.${e.pepBand}`), minutes: e.pepDelayMinutes })}</span>
        <span>{e.sourceKnown === null ? t("hrOccHealth.source.unrecorded") : e.sourceKnown ? t("hrOccHealth.source.known") : t("hrOccHealth.source.unknown")}</span>
      </div>
      <form style={formStyle} onSubmit={(ev) => { ev.preventDefault(); if (pepAt !== "") save.mutate({ pepStartedAt: istInstant(pepAt) }); }}>
        <label style={labelStyle}>{t("hrOccHealth.pepAt")}
          <input type="datetime-local" data-testid="hr-occhealth-pep-at" value={pepAt} onChange={(ev) => setPepAt(ev.target.value)} />
        </label>
        <button type="submit" className="pri" data-testid="hr-occhealth-pep-save" disabled={pepAt === "" || save.isPending}>{t("hrOccHealth.save")}</button>
        <label style={labelStyle}>{t("hrOccHealth.sourceLabel")}
          <select data-testid="hr-occhealth-source" value={e.sourceKnown === null ? "" : String(e.sourceKnown)}
            onChange={(ev) => { if (ev.target.value !== "") save.mutate({ sourceKnown: ev.target.value === "true" }); }}>
            <option value="">{t("hrOccHealth.source.unrecorded")}</option>
            <option value="true">{t("hrOccHealth.source.known")}</option>
            <option value="false">{t("hrOccHealth.source.unknown")}</option>
          </select>
        </label>
      </form>
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {e.followUps.map((f) => (
          <li key={f.key} data-testid={`hr-occhealth-fu-${e.id}-${f.key}`}>
            {t(`hrOccHealth.followUp.${f.key}`)}: {f.doneOn !== null ? t("hrOccHealth.doneOn", { date: longDate(f.doneOn) }) : (
              <>
                {t("hrOccHealth.dueOn", { date: longDate(f.dueOn) })}{" "}
                <input type="date" aria-label={t("hrOccHealth.doneLabel")} value={fuDates[f.key] ?? ""} max={istToday()}
                  onChange={(ev) => setFuDates({ ...fuDates, [f.key]: ev.target.value })} />{" "}
                <button type="button" className="sec" disabled={(fuDates[f.key] ?? "") === "" || save.isPending}
                  onClick={() => save.mutate({ [FU_FIELD[f.key]]: fuDates[f.key] })}>{t("hrOccHealth.markDone")}</button>
              </>
            )}
          </li>
        ))}
      </ul>
      {error !== null && <p role="alert" className="hr-msg err" style={{ padding: 0 }}>{error}</p>}
    </div>
  );
}

function Checks({ r, onDone }: { r: HrOccHealthRegister; onDone: (r: HrOccHealthRegister) => void }): React.ReactElement {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const [doneOn, setDoneOn] = useState(istToday());
  const [outcome, setOutcome] = useState<HrCheckOutcome>("fit");
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => recordHealthCheck(r.staffId, { doneOn, outcome }),
    onSuccess: (x) => { setError(null); onDone(x); }, onError: (e) => setError(errorText(e)),
  });
  const c = r.checks;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <h3 style={{ fontSize: 14, margin: 0 }}>{t("hrOccHealth.checksTitle")}</h3>
      <p style={{ margin: 0 }} data-testid="hr-occhealth-check-next">
        {t("hrOccHealth.nextCheck", { date: longDate(c.nextDueOn) })}
        {c.overdue && <> · <b style={{ color: "var(--red)" }}>{t("hrOccHealth.overdue")}</b></>}
      </p>
      {c.items.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {c.items.map((x) => <li key={x.id}>{longDate(x.doneOn)}: {t(`hrOccHealth.outcome.${x.outcome}`)}</li>)}
        </ul>
      )}
      <form style={formStyle} onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <label style={labelStyle}>{t("hrOccHealth.doneLabel")}
          <input type="date" data-testid="hr-occhealth-check-date" value={doneOn} max={istToday()} onChange={(e) => setDoneOn(e.target.value)} />
        </label>
        <label style={labelStyle}>{t("hrOccHealth.outcomeLabel")}
          <select data-testid="hr-occhealth-check-outcome" value={outcome} onChange={(e) => setOutcome(e.target.value as HrCheckOutcome)}>
            {HR_CHECK_OUTCOMES.map((o) => <option key={o} value={o}>{t(`hrOccHealth.outcome.${o}`)}</option>)}
          </select>
        </label>
        <button type="submit" className="pri" data-testid="hr-occhealth-check-save" disabled={doneOn === "" || add.isPending}>{t("hrOccHealth.recordCheck")}</button>
      </form>
      {error !== null && <p role="alert" className="hr-msg err" style={{ padding: 0 }}>{error}</p>}
    </div>
  );
}
