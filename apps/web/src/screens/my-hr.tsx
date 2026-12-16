import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { adminErrorCode, adminErrorMessage } from "../lib/admin-api";
import { dateLocale } from "../lib/date-locale";
import { CORRECTION_FIELDS, fetchMyCorrections, fetchMyHealth, fetchMyHr, fileCorrection } from "../lib/hr-me-api";
import { reportMyExposure } from "../lib/hr-occhealth-api";
import { HR_EXPOSURE_KINDS } from "../../../../packages/contracts/src/hr-occhealth";
import type { HrExposureKind } from "../../../../packages/contracts/src/hr-occhealth";
import type { HrCorrectionField, HrMeCredential, HrMeRecord, HrMeTraining, HrMyCorrection } from "../../../../packages/contracts/src/hr-me";

/**
 * ═══ #1182 HR-4 — MY HR (`/me/hr`) ═══
 *
 * The signed-in person's own HR record, from `GET /hr/me` and nothing else: Job, Leave, Credentials,
 * Training, Contact, then "My requests" — a short form to ask HR to correct a detail, and each
 * request's status (a declined one shows HR's note, to this person only). A login with no staff
 * record reads one line. Every status word and warning is the server's.
 */
type T = (k: string, o?: Record<string, unknown>) => string;

/** "2 Jan 2026" in the app's language. */
export function namedDate(d: string | null): string {
  if (d === null) return "";
  return new Date(`${d}T00:00:00Z`).toLocaleDateString(dateLocale(undefined, "en-GB"), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
/** "12 Jan" in the app's language: the Health card's dates are near, so no year. */
export function dayMonth(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString(dateLocale(undefined, "en-GB"), { day: "numeric", month: "short", timeZone: "UTC" });
}
/** "Induction (fire safety, …)" reads "Induction". */
const shortCourse = (name: string): string => name.split(" (")[0]!.trim();

function credentialLine(c: HrMeCredential, t: T): string {
  if (c.status === "expired") return t("myHr.credExpired", { name: c.name });
  if (c.daysLeft !== null && c.daysLeft <= 90) return t("myHr.credExpiring", { name: c.name, count: c.daysLeft });
  if (c.status === "not_verified") return t("myHr.credNotVerified", { name: c.name });
  return c.validTo === null ? t("myHr.credValid", { name: c.name }) : t("myHr.credValidUntil", { name: c.name, date: namedDate(c.validTo) });
}
function trainingLine(c: HrMeTraining, t: T): string {
  return t(`myHr.training.${c.status}`, { name: shortCourse(c.name) });
}

export function MyHr(): React.ReactElement {
  const { t } = useTranslation();
  const me = useQuery({ queryKey: ["hr", "me"], queryFn: fetchMyHr });
  return (
    <div className="page" data-testid="my-hr" style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 760 }}>
      <h1 style={{ margin: 0, fontSize: 20 }}>{t("myHr.title")}</h1>
      {me.isPending && <span className="dim">{t("myHr.loading")}</span>}
      {me.isError && <p role="alert" className="ro-alert">{adminErrorMessage(me.error)}</p>}
      {me.data !== undefined && !me.data.linked && <p data-testid="my-hr-unlinked" style={{ margin: 0 }}>{t("myHr.unlinked")}</p>}
      {me.data !== undefined && me.data.linked && <Record r={me.data} />}
    </div>
  );
}

function Card({ id, title, children }: { id: string; title: string; children: React.ReactNode }): React.ReactElement {
  return (
    <section className="box" data-testid={`my-hr-${id}`} style={{ display: "flex", flexDirection: "column", gap: 6, padding: "13px 15px" }}>
      <h2 className="tag" style={{ margin: 0 }}>{title}</h2>
      {children}
    </section>
  );
}

function Record({ r }: { r: HrMeRecord }): React.ReactElement {
  const { t } = useTranslation();
  const line = (label: string, value: string | null): React.ReactElement | null =>
    value === null || value === "" ? null : <span><span className="dim">{label}</span> {value}</span>;
  return (
    <>
      <ReportExposure />
      {r.warnings.length > 0 && (
        <ul data-testid="my-hr-warnings" role="status" style={{ margin: 0, paddingLeft: 18, color: "var(--red)", fontWeight: 600 }}>
          {r.warnings.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
      <Health />
      <Card id="job" title={t("myHr.job")}>
        <b>{r.fullName} · {r.staffCode}</b>
        <span>{[r.designation, r.departmentName].filter((x) => x !== null).join(" · ")}</span>
        {line(t("myHr.type"), r.employmentType === null ? null : t(`myHr.employmentType.${r.employmentType}`, { defaultValue: r.employmentType }))}
        {line(t("myHr.manager"), r.managerName)}
        {line(t("myHr.joined"), namedDate(r.joiningDate))}
        {r.confirmedOn !== null ? line(t("myHr.confirmed"), namedDate(r.confirmedOn)) : line(t("myHr.probationEnds"), namedDate(r.probationEndsOn))}
        {line(t("myHr.contractEnds"), namedDate(r.contractEndsOn))}
      </Card>
      <Card id="leave" title={t("myHr.leave")}>
        {r.leave.length === 0 && <span className="dim">{t("myHr.noLeave")}</span>}
        {r.leave.map((b) => <span key={b.kind} data-testid={`my-hr-leave-${b.kind}`}>{t(`hrLeave.kind.${b.kind}`, { defaultValue: b.name })}: <b>{b.balance}</b></span>)}
      </Card>
      <Card id="credentials" title={t("myHr.credentials")}>
        {r.credentials.length === 0 && <span className="dim">{t("myHr.noCredentials")}</span>}
        {r.credentials.map((c) => <span key={c.credentialKey} data-testid={`my-hr-cred-${c.credentialKey}`}>{credentialLine(c, t)}</span>)}
      </Card>
      <Card id="training" title={t("myHr.trainingTitle")}>
        {r.training.length === 0 && <span className="dim">{t("myHr.noTraining")}</span>}
        {r.training.map((c) => <span key={c.courseKey} data-testid={`my-hr-training-${c.courseKey}`}>{trainingLine(c, t)}</span>)}
      </Card>
      <Card id="contact" title={t("myHr.contact")}>
        {line(t("myHr.field.mobile"), r.mobile)}
        {line(t("myHr.field.email"), r.email)}
        {line(t("myHr.field.date_of_birth"), namedDate(r.dateOfBirth))}
        {line(t("myHr.field.emergency_name"), r.emergencyName)}
        {line(t("myHr.field.emergency_phone"), r.emergencyPhone)}
      </Card>
      <Requests />
    </>
  );
}

function Requests(): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["hr", "me", "corrections"], queryFn: fetchMyCorrections });
  const [field, setField] = useState<HrCorrectionField>("mobile");
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => fileCorrection({ field, newValue: value.trim(), ...(note.trim() === "" ? {} : { note: note.trim() }) }),
    onSuccess: () => { setValue(""); setNote(""); setError(null); void qc.invalidateQueries({ queryKey: ["hr", "me", "corrections"] }); },
    onError: (e) => {
      const code = adminErrorCode(e);
      setError(code !== null && t(`myHr.error.${code}`, { defaultValue: "" }) !== "" ? t(`myHr.error.${code}`) : adminErrorMessage(e));
    },
  });
  return (
    <section className="box" style={{ display: "flex", flexDirection: "column", gap: 10, padding: "13px 15px" }}>
      <h2 className="tag" style={{ margin: 0 }}>{t("myHr.requests")}</h2>
      <form style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}
        onSubmit={(e) => { e.preventDefault(); if (value.trim() !== "") send.mutate(); }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span className="dim">{t("myHr.form.field")}</span>
          <select data-testid="correction-field" value={field} onChange={(e) => setField(e.target.value as HrCorrectionField)}>
            {CORRECTION_FIELDS.map((f) => <option key={f} value={f}>{t(`myHr.field.${f}`)}</option>)}
          </select>
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span className="dim">{t("myHr.form.value")}</span>
          <input data-testid="correction-value" value={value} maxLength={120} onChange={(e) => setValue(e.target.value)}
            placeholder={field === "date_of_birth" ? "YYYY-MM-DD" : undefined} />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1, minWidth: 160 }}>
          <span className="dim">{t("myHr.form.note")}</span>
          <input data-testid="correction-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button type="submit" className="pri" data-testid="correction-send" disabled={send.isPending || value.trim() === ""}>{t("myHr.form.send")}</button>
      </form>
      {error !== null && <p role="alert" className="ro-alert" data-testid="correction-error" style={{ margin: 0 }}>{error}</p>}
      <div data-testid="my-hr-corrections" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {(list.data?.items ?? []).length === 0 && <span className="dim">{t("myHr.noRequests")}</span>}
        {(list.data?.items ?? []).map((c) => <RequestRow key={c.id} c={c} />)}
      </div>
    </section>
  );
}

function RequestRow({ c }: { c: HrMyCorrection }): React.ReactElement {
  const { t } = useTranslation();
  const tone = c.status === "applied" ? "var(--green)" : c.status === "declined" ? "var(--red)" : undefined;
  return (
    <div data-testid={`my-hr-correction-${c.id}`} style={{ display: "flex", flexWrap: "wrap", gap: 8, padding: "6px 0", borderTop: "1px solid var(--line, #0001)" }}>
      <b>{t(`myHr.field.${c.field}`)}</b>
      <span>{c.newValue}</span>
      <span style={{ color: tone, fontWeight: 600 }}>{t(`myHr.status.${c.status}`)}</span>
      {c.decisionNote !== null && <span className="dim">{c.decisionNote}</span>}
    </div>
  );
}

/**
 * #1185 HR-7 — "Needle-stick or splash? Report it now": Needle-stick / Splash / Other, one confirm, one POST, then
 * what to do. Linked logins only (the server refuses the rest). It sends the time and the kind pressed (the
 * register's, never the alert's) and nothing about the source.
 */
function ReportExposure(): React.ReactElement {
  const { t } = useTranslation();
  const report = useMutation({ mutationFn: (kind: HrExposureKind) => reportMyExposure(kind) });
  const press = (kind: HrExposureKind): void => {
    if (report.isPending || report.isSuccess) return;
    if (!window.confirm(t("myHr.exposure.confirm"))) return;
    report.mutate(kind);
  };
  return (
    <section className="box" data-testid="my-hr-exposure" style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", padding: "11px 15px" }}>
      <b style={{ flex: "1 1 auto" }}>{t("myHr.exposure.title")}</b>
      {!report.isSuccess && HR_EXPOSURE_KINDS.map((k) => (
        <button key={k} type="button" className="pri" data-testid={`my-hr-exposure-report-${k}`} disabled={report.isPending} onClick={() => press(k)}>
          {t(`myHr.exposure.kind.${k}`)}
        </button>
      ))}
      {report.isSuccess && <p role="status" data-testid="my-hr-exposure-done" style={{ margin: 0, fontWeight: 600, width: "100%" }}>{t("myHr.exposure.done")}</p>}
      {report.isError && <p role="alert" className="ro-alert" style={{ margin: 0, width: "100%" }}>{adminErrorMessage(report.error)}</p>}
    </section>
  );
}

/**
 * #1205 — "Health": the person's own due dates from `GET /hr/me/health` (dates only, never a result), one plain
 * line each. No card at all when nothing is due, when the record is not linked, or when the read fails.
 */
function Health(): React.ReactElement | null {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["hr", "me", "health"], queryFn: fetchMyHealth });
  const h = q.data;
  if (h === undefined || h.linked !== true) return null;
  const lines: { id: string; text: string }[] = [];
  if (h.hepbDoseDueOn !== null) lines.push({ id: "hepb", text: t("myHr.health.hepbDose", { date: dayMonth(h.hepbDoseDueOn) }) });
  if (h.titreDueOn !== null) lines.push({ id: "titre", text: t("myHr.health.titre", { date: dayMonth(h.titreDueOn) }) });
  for (const d of h.exposureFollowUpsDueOn ?? []) lines.push({ id: "followup", text: t("myHr.health.followUp", { date: dayMonth(d) }) });
  if (h.healthCheckDueOn !== null) lines.push({ id: "check", text: t("myHr.health.check", { date: dayMonth(h.healthCheckDueOn) }) });
  if (lines.length === 0) return null;
  return (
    <Card id="health" title={t("myHr.health.title")}>
      {lines.map((l, i) => <span key={`${l.id}-${String(i)}`} data-testid={`my-hr-health-${l.id}`}>{l.text}</span>)}
    </Card>
  );
}
