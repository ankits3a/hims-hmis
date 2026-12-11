import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PaperScreen } from "../components/paper-screen";
import { useAuth } from "../lib/auth";
import { adminErrorCode, adminErrorMessage } from "../lib/admin-api";
import { dateLocale } from "../lib/date-locale";
import { addHrCaseStep, hrCase, hrCasePeople, hrCases, openHrCase } from "../lib/hr-cases-api";
import { HrTabs } from "./hr-training";
import { istToday } from "./hr-staff-model";
import { HR_CASE_KINDS, HR_CASE_PERMISSIONS } from "../../../../packages/contracts/src/hr-cases";
import type { HrCaseKind, HrCaseOpenBody, HrCaseRow, HrCaseView } from "../../../../packages/contracts/src/hr-cases";
import "./admin-users.css";
import "./hr-staff.css";

/**
 * ═══ #1184 HR-6 — CASE FILES (`/hr/cases`) ═══
 *
 * Grievances, POSH complaints and discipline, each kind behind its own permission: the screen shows only the
 * kinds the viewer holds (the server refuses the rest anyway). The list: number, kind, opened on, status and the
 * next clock date ("Due soon" in red within 7 days or past). New case opens one; a row opens the case — a read
 * the server records — with its step log and "Add step", which offers only the steps that may come next.
 */
type T = ReturnType<typeof useTranslation>["t"];

/** "1 December 2026": the month named, in the reader's language. */
export function caseDate(d: string | null | undefined): string {
  if (d === null || d === undefined || d === "") return "";
  return new Date(`${d}T00:00:00Z`).toLocaleDateString(dateLocale(undefined, "en-GB"), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

const stepWord = (t: T, step: string): string => t(`hrCases.step.${step}`, { defaultValue: step });

function useErrorText(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    const code = adminErrorCode(e);
    return code !== null && t(`hrCases.error.${code}`, { defaultValue: "" }) !== "" ? t(`hrCases.error.${code}`) : adminErrorMessage(e);
  };
}

export function HrCases(): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const kinds = HR_CASE_KINDS.filter((k) => can(HR_CASE_PERMISSIONS[k]));
  const [picked, setPicked] = useState<HrCaseKind | null>(null);
  const kind = picked !== null && kinds.includes(picked) ? picked : kinds[0] ?? null;
  const [dueSoon, setDueSoon] = useState(false);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const list = useQuery({ queryKey: ["hr", "cases", kind, dueSoon], queryFn: () => hrCases(kind!, dueSoon), enabled: kind !== null });
  const rows = list.data?.cases ?? [];

  return (
    <PaperScreen testId="hr-cases" style={{ padding: "18px 22px 18px", gap: 16 }}>
      <div className="au hr" style={{ display: "contents" }}>
        <div className="au-head">
          <h1>{t("hrCases.heading")}</h1>
          <HrTabs current="cases" />
          <span className="au-grow" />
          {kind !== null && <button type="button" className="pri" data-testid="hr-case-new" onClick={() => { setOpenId(null); setCreating(true); }}>{t("hrCases.new")}</button>}
        </div>
        {kind === null && <p className="hr-msg" data-testid="hr-cases-forbidden">{t("hrCases.forbidden")}</p>}
        {kind !== null && (
          <div className="au-find" role="group" aria-label={t("hrCases.kindLabel")}>
            {kinds.map((k) => (
              <button key={k} type="button" className="au-chip" data-testid={`hr-cases-kind-${k}`} aria-pressed={k === kind}
                style={k === kind ? { fontWeight: 700 } : undefined} onClick={() => { setPicked(k); setOpenId(null); setCreating(false); }}>
                {t(`hrCases.kind.${k}`)}
              </button>
            ))}
            <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13 }}>
              <input type="checkbox" data-testid="hr-cases-due-soon" checked={dueSoon} onChange={(e) => setDueSoon(e.target.checked)} />
              {t("hrCases.dueSoonOnly")}
            </label>
          </div>
        )}

        {creating && kind !== null && <NewCase kind={kind} onClose={() => setCreating(false)} onOpened={(id) => { setCreating(false); setOpenId(id); }} />}
        {openId !== null && <CaseView id={openId} onClose={() => setOpenId(null)} />}

        {kind !== null && (
          <div className="au-list box">
            {list.isError ? <p role="alert" className="hr-msg err">{adminErrorMessage(list.error)}</p>
              : list.data === undefined ? <p className="hr-msg">{t("app.loading")}</p>
                : (
                  <div className="au-rows" data-testid="hr-cases-list">
                    {rows.length === 0 && <p className="hr-msg">{t("hrCases.none")}</p>}
                    {rows.map((r) => <CaseLine key={r.id} r={r} onOpen={() => { setCreating(false); setOpenId(r.id); }} />)}
                  </div>
                )}
          </div>
        )}
      </div>
    </PaperScreen>
  );
}

function CaseLine({ r, onOpen }: { r: HrCaseRow; onOpen: () => void }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <button type="button" className="au-row" data-testid={`hr-case-row-${r.id}`} onClick={onOpen}
      style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "baseline", textAlign: "left", width: "100%", background: "none", border: 0, cursor: "pointer", padding: "10px 14px" }}>
      <b>{r.number}</b>
      <span className="au-sub">{t(`hrCases.kind.${r.kind}`)}</span>
      <span className="au-sub">{t("hrCases.openedOn", { date: caseDate(r.openedOn) })}</span>
      <span className="au-pill">{stepWord(t, r.status)}</span>
      {r.nextDue !== null && <span>{t(`hrCases.clock.${r.nextDue.clock}`)} {caseDate(r.nextDue.date)}</span>}
      {r.dueSoon && <b data-testid="hr-case-due-soon" style={{ color: "var(--red)" }}>{t("hrCases.dueSoon")}</b>}
    </button>
  );
}

function NewCase({ kind, onClose, onOpened }: { kind: HrCaseKind; onClose: () => void; onOpened: (id: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorText = useErrorText();
  const people = useQuery({ queryKey: ["hr", "cases", "people"], queryFn: hrCasePeople });
  const [formKind, setFormKind] = useState<HrCaseKind>(kind);
  const [subject, setSubject] = useState("");
  const [complainant, setComplainant] = useState("");
  const [incidentOn, setIncidentOn] = useState("");
  const [text, setText] = useState("");
  const [lateReason, setLateReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { can } = useAuth();
  const kinds = HR_CASE_KINDS.filter((k) => can(HR_CASE_PERMISSIONS[k]));
  const needsComplainant = formKind !== "discipline";

  const send = useMutation({
    mutationFn: () => {
      const body: HrCaseOpenBody = {
        kind: formKind, subjectStaffId: subject,
        ...(complainant !== "" ? { complainantStaffId: complainant } : {}),
        incidentOn, text: text.trim(),
        ...(lateReason.trim() !== "" ? { lateReason: lateReason.trim() } : {}),
      };
      return openHrCase(body);
    },
    onSuccess: (c) => { void qc.invalidateQueries({ queryKey: ["hr", "cases"] }); onOpened(c.id); },
    onError: (e) => setError(errorText(e)),
  });
  const ready = subject !== "" && (!needsComplainant || complainant !== "") && incidentOn !== "" && text.trim() !== "";
  const options = people.data?.people ?? [];
  const personOptions = options.map((p) => <option key={p.id} value={p.id}>{p.fullName} · {p.staffCode}</option>);

  return (
    <form className="box" data-testid="hr-case-form" style={{ display: "flex", flexDirection: "column", gap: 10, padding: "12px 14px" }}
      onSubmit={(e) => { e.preventDefault(); setError(null); if (ready) send.mutate(); }}>
      <b>{t("hrCases.newHeading")}</b>
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>{t("hrCases.kindLabel")}
        <select data-testid="hr-case-form-kind" value={formKind} onChange={(e) => setFormKind(e.target.value as HrCaseKind)}>
          {kinds.map((k) => <option key={k} value={k}>{t(`hrCases.kind.${k}`)}</option>)}
        </select>
      </label>
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>{t(formKind === "discipline" ? "hrCases.charged" : "hrCases.subject")}
        <select data-testid="hr-case-subject" value={subject} onChange={(e) => setSubject(e.target.value)}>
          <option value="">{t("hrCases.pick")}</option>
          {personOptions}
        </select>
      </label>
      {needsComplainant && (
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>{t("hrCases.complainant")}
          <select data-testid="hr-case-complainant" value={complainant} onChange={(e) => setComplainant(e.target.value)}>
            <option value="">{t("hrCases.pick")}</option>
            {personOptions}
          </select>
        </label>
      )}
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>{t("hrCases.incidentOn")}
        <input type="date" data-testid="hr-case-incident" value={incidentOn} max={istToday()} onChange={(e) => setIncidentOn(e.target.value)} />
      </label>
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>{t("hrCases.text")}
        <textarea data-testid="hr-case-text" value={text} maxLength={2000} rows={3} onChange={(e) => setText(e.target.value)} />
      </label>
      {formKind !== "discipline" && (
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>{t(`hrCases.lateReason.${formKind}`)}
          <input data-testid="hr-case-late" value={lateReason} maxLength={500} onChange={(e) => setLateReason(e.target.value)} />
        </label>
      )}
      {error !== null && <p role="alert" className="hr-msg err" style={{ padding: 0 }}>{error}</p>}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="submit" className="pri" data-testid="hr-case-open" disabled={!ready || send.isPending}>{t("hrCases.open")}</button>
        <button type="button" className="sec" onClick={onClose}>{t("hrCases.cancel")}</button>
      </div>
    </form>
  );
}

function CaseView({ id, onClose }: { id: string; onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorText = useErrorText();
  const view = useQuery({ queryKey: ["hr", "case", id], queryFn: () => hrCase(id) });
  const [step, setStep] = useState("");
  const [onDate, setOnDate] = useState(istToday());
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => addHrCaseStep(id, { step, onDate, text: text.trim() }),
    onSuccess: (c: HrCaseView) => {
      qc.setQueryData(["hr", "case", id], c);
      void qc.invalidateQueries({ queryKey: ["hr", "cases"] });
      setStep(""); setText(""); setError(null);
    },
    onError: (e) => setError(errorText(e)),
  });
  const c = view.data;
  return (
    <div className="box" data-testid="hr-case-view" style={{ display: "flex", flexDirection: "column", gap: 10, padding: "12px 14px" }}>
      {view.isError && <p role="alert" className="hr-msg err">{adminErrorMessage(view.error)}</p>}
      {c === undefined && !view.isError && <p className="hr-msg">{t("app.loading")}</p>}
      {c !== undefined && (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "baseline" }}>
            <b>{c.number}</b>
            <span className="au-sub">{t(`hrCases.kind.${c.kind}`)}</span>
            <span className="au-pill">{stepWord(t, c.status)}</span>
            <span className="au-grow" />
            <button type="button" className="sec" onClick={onClose}>{t("hrCases.close")}</button>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 14, fontSize: 13 }}>
            <span><span className="dim">{t(c.kind === "discipline" ? "hrCases.charged" : "hrCases.subject")}</span> {c.subject.fullName} · {c.subject.staffCode}</span>
            {c.complainant !== null && <span><span className="dim">{t("hrCases.complainant")}</span> {c.complainant.fullName} · {c.complainant.staffCode}</span>}
            <span><span className="dim">{t("hrCases.incidentOn")}</span> {caseDate(c.incidentOn)}</span>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 14, fontSize: 13 }} data-testid="hr-case-clocks">
            {(["decideBy", "inquiryBy", "actionBy", "replyDue", "appealUntil"] as const).filter((k) => c[k] !== null).map((k) => (
              <span key={k}><span className="dim">{t(`hrCases.dates.${k}`)}</span> {caseDate(c[k])}</span>
            ))}
            {c.kind === "grievance" && c.status === "received" && <span className="dim">{t("hrCases.ackHint")}</span>}
            {c.dueSoon && <b style={{ color: "var(--red)" }}>{t("hrCases.dueSoon")}</b>}
          </div>
          {c.lateReason !== null && <p style={{ margin: 0, fontSize: 13 }}><span className="dim">{t("hrCases.lateWhy")}</span> {c.lateReason}</p>}
          <ol data-testid="hr-case-steps" style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6 }}>
            {c.steps.map((s) => (
              <li key={s.id}>
                <b>{stepWord(t, s.step)}</b> <span className="au-sub">{caseDate(s.onDate)}{s.by !== null ? ` · ${s.by.name}` : ""}</span>
                <div style={{ whiteSpace: "pre-wrap", fontSize: 13 }}>{s.text}</div>
              </li>
            ))}
          </ol>
          {c.nextSteps.length > 0 && (
            <form style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
              onSubmit={(e) => { e.preventDefault(); if (step !== "" && text.trim() !== "") add.mutate(); }}>
              <b>{t("hrCases.addStep")}</b>
              <select data-testid="hr-case-step-select" value={step} aria-label={t("hrCases.stepLabel")} onChange={(e) => setStep(e.target.value)}>
                <option value="">{t("hrCases.pick")}</option>
                {c.nextSteps.map((s) => <option key={s} value={s}>{stepWord(t, s)}</option>)}
              </select>
              <input type="date" data-testid="hr-case-step-date" value={onDate} max={istToday()} aria-label={t("hrCases.onDate")} onChange={(e) => setOnDate(e.target.value)} />
              <input data-testid="hr-case-step-text" value={text} maxLength={2000} placeholder={t("hrCases.stepText")} aria-label={t("hrCases.stepText")}
                onChange={(e) => setText(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
              <button type="submit" className="pri" data-testid="hr-case-step-add" disabled={add.isPending || step === "" || text.trim() === ""}>{t("hrCases.save")}</button>
            </form>
          )}
          {error !== null && <p role="alert" className="hr-msg err" style={{ padding: 0 }}>{error}</p>}
        </>
      )}
    </div>
  );
}
