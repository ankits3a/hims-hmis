import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PaperScreen } from "../components/paper-screen";
import { DeskModal } from "../components/desk-modal";
import { SubmitButton } from "../components/submit-button";
import { useAuth } from "../lib/auth";
import { adminErrorMessage } from "../lib/admin-api";
import { listHrStaff } from "../lib/hr-api";
import { addHrTrainingCourse, changeHrTrainingCourse, hrTrainingCourses, hrTrainingDue, recordHrTrainingSession } from "../lib/hr-training-api";
import { useTrainingErrorText } from "./hr-staff-training";
import { istToday, showDate } from "./hr-staff-model";
import { clinicalGroupOf } from "../../../../packages/contracts/src/hr-credentials";
import type { HrStaffRow } from "../../../../packages/contracts/src/hr-staff";
import type { HrTrainingAudience, HrTrainingCourseView, HrTrainingDueRow } from "../../../../packages/contracts/src/hr-training";
import "./admin-users.css";
import "./hr-staff.css";

/**
 * #1181 HR-3 — TRAINING: a card per active course (who it is for, how long it lasts, overdue and due-soon
 * counts; a click filters the due list), the due list (department and status filters), "Record a session"
 * and the course list. Every status and count is the server's (`GET /hr/training/due`, at today, IST).
 * Without `hr.staff.manage` the screen reads only.
 */
const AUDIENCES: readonly HrTrainingAudience[] = ["everyone", "clinical", "nurses"];

/** The HR screens, as tabs in each header. #1182 HR-4: Requests, for `hr.staff.manage` holders only. */
export function HrTabs({ current }: { current: "staff" | "training" | "requests" | "cases" | "occhealth" | "overtime" }): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  // #1184 HR-6 — a committee member may hold a case permission and no staff read: each tab shows to its own holders.
  const read = can("hr.staff.read");
  const cases = can("hr.grievance.manage") || can("hr.posh.manage") || can("hr.discipline.manage");
  const tab = (key: "staff" | "training" | "requests" | "cases" | "occhealth" | "overtime", to: string): React.ReactElement => (
    <Link to={to} className="au-chip" data-testid={`hr-tab-${key}`} aria-current={current === key ? "page" : undefined}
      style={{ textDecoration: "none", ...(current === key ? { fontWeight: 700 } : {}) }}>
      {t(`hrTraining.tab.${key}`)}
    </Link>
  );
  return (
    <nav aria-label={t("hrTraining.tab.label")} style={{ display: "flex", gap: 6 }}>
      {read && tab("staff", "/hr/staff")}{read && tab("training", "/hr/training")}{can("hr.staff.manage") && tab("requests", "/hr/requests")}
      {cases && tab("cases", "/hr/cases")}
      {/* #1236 HR-9 — the HR head and HR & payroll; the server also asks the role. */}
      {can("attendance.all.read") && tab("overtime", "/hr/overtime")}
      {/* #1185 HR-7 — the occupational health register: the staff health doctor alone. */}
      {can("hr.occhealth.manage") && tab("occhealth", "/hr/occhealth")}
    </nav>
  );
}

/** Whether a person (their job in force) is in a course's audience: HR-1's clinical groups, as the server reads them. */
export function inAudience(audience: HrTrainingAudience, r: Pick<HrStaffRow, "grade" | "employmentType" | "status">): boolean {
  if (r.status === "left") return false;
  if (audience === "everyone") return true;
  const group = clinicalGroupOf(r.grade, r.employmentType);
  return audience === "clinical" ? group !== null : group === "nurse";
}

export function HrTraining(): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const manage = can("hr.staff.manage");
  const [course, setCourse] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [status, setStatus] = useState<"" | "due_soon" | "overdue">("");
  const [recording, setRecording] = useState(false);
  const [editing, setEditing] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const courses = useQuery({ queryKey: ["hr", "training", "courses"], queryFn: hrTrainingCourses });
  const filters = { course: course || undefined, departmentId: departmentId || undefined, status: status || undefined };
  const due = useQuery({ queryKey: ["hr", "training", "due", filters], queryFn: () => hrTrainingDue(filters) });
  const staff = useQuery({ queryKey: ["hr", "staff", {}], queryFn: () => listHrStaff({}) });
  const departments = staff.data?.departments ?? [];
  const active = (courses.data?.courses ?? []).filter((c) => c.active);
  const counts = new Map((due.data?.counts ?? []).map((c) => [c.courseKey, c]));
  const names = new Map((courses.data?.courses ?? []).map((c) => [c.key, c]));
  const rows = due.data?.rows ?? [];

  return (
    <PaperScreen testId="hr-training" style={{ padding: "18px 22px 18px", gap: 16 }}>
      <div className="au hr" style={{ display: "contents" }}>
        <div className="au-head">
          <h1>{t("hrTraining.heading")}</h1>
          <HrTabs current="training" />
          <span className="au-grow" />
          {manage && <button type="button" className="sec" data-testid="hr-training-courses-open" onClick={() => setEditing(true)}>{t("hrTraining.courses.open")}</button>}
          {manage && <button type="button" className="pri" data-testid="hr-training-record" onClick={() => { setDone(null); setRecording(true); }}>{t("hrTraining.record")}</button>}
        </div>
        {done !== null && <p role="status" data-testid="hr-training-done" style={{ margin: 0, fontWeight: 600, color: "var(--green)" }}>{done}</p>}

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 10 }} role="group" aria-label={t("hrTraining.cards")}>
          {active.map((c) => {
            const n = counts.get(c.key);
            const on = course === c.key;
            return (
              <button key={c.key} type="button" className="box" data-testid={`hr-training-card-${c.key}`} aria-pressed={on}
                onClick={() => setCourse(on ? "" : c.key)}
                style={{ textAlign: "left", padding: "12px 14px", display: "flex", flexDirection: "column", gap: 6, cursor: "pointer", outline: on ? "2px solid var(--green)" : undefined }}>
                <b style={{ fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>
                  {t(`hrTraining.course.${c.key}`, { defaultValue: c.name })}
                </b>
                <span className="au-sub" style={{ fontSize: 12 }}>{t(`hrTraining.audience.${c.audience}`)} · {validityWords(c, t)}</span>
                <span style={{ display: "flex", gap: 12, fontSize: 13 }}>
                  <span><b data-testid="hr-training-card-overdue" style={{ color: (n?.overdue ?? 0) > 0 ? "var(--red)" : undefined }}>{n?.overdue ?? 0}</b> {t("hrTraining.status.overdue")}</span>
                  <span><b data-testid="hr-training-card-due-soon">{n?.dueSoon ?? 0}</b> {t("hrTraining.status.due_soon")}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="au-find">
          <label className="sr-only" htmlFor="hr-training-dept">{t("hrTraining.department")}</label>
          <select id="hr-training-dept" className="au-role-filter" data-testid="hr-training-filter-department" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">{t("hrTraining.anyDepartment")}</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <label className="sr-only" htmlFor="hr-training-status">{t("hrTraining.statusLabel")}</label>
          <select id="hr-training-status" className="au-role-filter" data-testid="hr-training-filter-status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="">{t("hrTraining.anyStatus")}</option>
            <option value="overdue">{t("hrTraining.status.overdue")}</option>
            <option value="due_soon">{t("hrTraining.status.due_soon")}</option>
          </select>
          {course !== "" && (
            <button type="button" className="au-chip" aria-pressed data-testid="hr-training-filter-course" onClick={() => setCourse("")}>
              {t(`hrTraining.course.${course}`, { defaultValue: names.get(course)?.name ?? course })} ×
            </button>
          )}
        </div>

        <div className="au-list box">
          {due.isError ? <p role="alert" className="hr-msg err">{adminErrorMessage(due.error)}</p>
            : due.data === undefined ? <p className="hr-msg">{t("app.loading")}</p>
              : (
                <div className="au-rows" data-testid="hr-training-due">
                  {rows.length === 0 && <p className="hr-msg">{t("hrTraining.nobodyDue")}</p>}
                  {rows.map((r) => <DueLine key={`${r.staffId}-${r.courseKey}`} r={r} courseName={names.get(r.courseKey)?.name ?? r.courseKey} />)}
                </div>
              )}
        </div>
      </div>

      {manage && recording && (
        <SessionModal courses={active} departments={departments} people={staff.data?.rows ?? []} initialCourse={course || active[0]?.key || ""}
          onClose={() => setRecording(false)} onDone={(n) => { setRecording(false); setDone(t("hrTraining.session.done", { count: n })); }} />
      )}
      {manage && <CoursesModal open={editing} courses={courses.data?.courses ?? []} onClose={() => setEditing(false)} />}
    </PaperScreen>
  );
}

type T = (key: string, opts?: Record<string, unknown>) => string;
function validityWords(c: Pick<HrTrainingCourseView, "validityMonths">, t: T): string {
  return c.validityMonths === null ? t("hrTraining.once") : t("hrTraining.months", { count: c.validityMonths });
}

function DueLine({ r, courseName }: { r: HrTrainingDueRow; courseName: string }): React.ReactElement {
  const { t } = useTranslation();
  const date = r.dueOn ?? r.validUntil;
  return (
    <div className="au-row" data-testid={`hr-training-due-${r.staffId}-${r.courseKey}`}
      style={{ display: "grid", gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1.6fr) minmax(0, 2fr) 130px", gap: 12, alignItems: "center", padding: "8px 16px" }}>
      <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <span className="au-name">{r.fullName}</span>
        <span className="au-sub">{r.staffCode}</span>
      </span>
      <span className="hr-cell">{r.departmentName ?? ""}</span>
      <span className="hr-cell">{t(`hrTraining.course.${r.courseKey}`, { defaultValue: courseName })}</span>
      <span className="hr-cell">
        <span className={`au-pill hr-training-${r.status}`}>{t(`hrTraining.status.${r.status}`)}</span>
        {date !== null && <span className="au-note">{t(r.dueOn !== null ? "hrTraining.dueOn" : r.status === "overdue" ? "hrTraining.ended" : "hrTraining.validUntil", { date: showDate(date) })}</span>}
      </span>
    </div>
  );
}

/** Record a session: course, date, trainer, note, then the people (by department). Anyone outside the audience cannot be ticked. */
function SessionModal({ courses, departments, people, initialCourse, onClose, onDone }: {
  courses: HrTrainingCourseView[]; departments: { id: string; name: string }[]; people: HrStaffRow[]; initialCourse: string;
  onClose: () => void; onDone: (n: number) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorText = useTrainingErrorText();
  const [courseKey, setCourseKey] = useState(initialCourse);
  const [heldOn, setHeldOn] = useState(istToday());
  const [trainer, setTrainer] = useState("");
  const [note, setNote] = useState("");
  const [dept, setDept] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const course = courses.find((c) => c.key === courseKey);
  const statuses = useQuery({ queryKey: ["hr", "training", "due", { course: courseKey }], queryFn: () => hrTrainingDue({ course: courseKey }), enabled: courseKey !== "" });
  const statusOf = useMemo(() => new Map((statuses.data?.rows ?? []).map((r) => [r.staffId, r.status])), [statuses.data]);
  const shown = people.filter((p) => p.status !== "left" && (dept === "" || p.departmentId === dept));
  const toggle = (id: string): void => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const ok = course !== undefined && heldOn !== "" && trainer.trim() !== "" && picked.size > 0;
  const save = async (): Promise<void> => {
    setError(null);
    try {
      const reply = await recordHrTrainingSession({ courseKey, heldOn, trainerName: trainer.trim(), ...(note.trim() === "" ? {} : { note: note.trim() }), staffIds: [...picked] });
      await qc.invalidateQueries({ queryKey: ["hr", "training"] });
      await qc.invalidateQueries({ queryKey: ["hr", "staff"] });
      onDone(reply.records.length > 0 ? reply.records.length : picked.size);
    } catch (e) { setError(errorText(e)); }
  };
  return (
    <DeskModal open onClose={onClose} titleId="hr-training-session-title" testId="hr-training-session" width={620} title={t("hrTraining.session.title")}>
      <form className="hr-form" style={{ display: "flex", flexDirection: "column", gap: 10 }} onSubmit={(e) => { e.preventDefault(); if (ok) void save(); }}>
        <label className="lbl">{t("hrTraining.session.course")}
          <select className="in" data-testid="hr-training-session-course" value={courseKey} onChange={(e) => { setCourseKey(e.target.value); setPicked(new Set()); }}>
            {courses.map((c) => <option key={c.key} value={c.key}>{t(`hrTraining.course.${c.key}`, { defaultValue: c.name })}</option>)}
          </select>
        </label>
        <label className="lbl">{t("hrTraining.session.date")}
          <input type="date" className="in" data-testid="hr-training-session-date" required max={istToday()} value={heldOn} onChange={(e) => setHeldOn(e.target.value)} />
        </label>
        <label className="lbl">{t("hrTraining.session.trainer")}
          <input className="in" data-testid="hr-training-session-trainer" required maxLength={120} value={trainer} onChange={(e) => setTrainer(e.target.value)} />
        </label>
        <label className="lbl">{t("hrTraining.session.note")}
          <input className="in" data-testid="hr-training-session-note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <label className="lbl">{t("hrTraining.department")}
          <select className="in" data-testid="hr-training-pick-department" value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="">{t("hrTraining.anyDepartment")}</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <div data-testid="hr-training-pick" style={{ maxHeight: 260, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
          {shown.length === 0 && <p className="hint" style={{ margin: 0 }}>{t("hrTraining.session.nobody")}</p>}
          {shown.map((p) => {
            const inside = course !== undefined && inAudience(course.audience, p);
            const word = !inside ? "not_needed" : statusOf.get(p.id) ?? "done";
            return (
              <label key={p.id} className="hr-check" style={inside ? undefined : { opacity: 0.55 }}>
                <input type="checkbox" data-testid={`hr-training-pick-${p.id}`} disabled={!inside} checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
                <span style={{ flex: 1, minWidth: 0 }}>{p.fullName} · {p.staffCode}{p.departmentName === null ? "" : ` · ${p.departmentName}`}</span>
                <span className={`au-pill hr-training-${word}`}>{t(`hrTraining.status.${word}`)}</span>
              </label>
            );
          })}
        </div>
        {error !== null && <p role="alert" data-testid="hr-training-session-error" className="err">{error}</p>}
        <div style={{ display: "flex", gap: 8 }}>
          <SubmitButton plain type="button" className="pri" data-testid="hr-training-session-save" disabled={!ok} onClick={async () => { if (ok) await save(); }}>
            {t("hrTraining.session.save", { count: picked.size })}
          </SubmitButton>
          <button type="button" className="sec" onClick={onClose}>{t("hrTraining.cancel")}</button>
        </div>
      </form>
    </DeskModal>
  );
}

/** Courses: add one, switch one on or off. */
function CoursesModal({ open, courses, onClose }: { open: boolean; courses: HrTrainingCourseView[]; onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const errorText = useTrainingErrorText();
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [audience, setAudience] = useState<HrTrainingAudience>("everyone");
  const [months, setMonths] = useState("");
  const [days, setDays] = useState("30");
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    try { await fn(); await qc.invalidateQueries({ queryKey: ["hr", "training"] }); return true; } catch (e) { setError(errorText(e)); return false; }
  };
  const m = months.trim() === "" ? null : Number(months);
  const d = Number(days);
  const add = async (): Promise<void> => {
    if (!valid) return;
    if (await run(() => addHrTrainingCourse({ key, name: name.trim(), audience, validityMonths: m, dueAfterJoiningDays: d }))) { setKey(""); setName(""); setMonths(""); setDays("30"); }
  };
  const valid = /^[a-z][a-z0-9_]{1,39}$/.test(key) && name.trim() !== "" && (m === null || (Number.isInteger(m) && m >= 1 && m <= 120)) && Number.isInteger(d) && d >= 0 && d <= 365 && days.trim() !== "";
  return (
    <DeskModal open={open} onClose={onClose} titleId="hr-training-courses-title" testId="hr-training-courses" width={620} title={t("hrTraining.courses.title")}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {courses.map((c) => (
          <div key={c.key} className="rolecard" data-testid={`hr-training-course-row-${c.key}`} style={c.active ? undefined : { opacity: 0.6 }}>
            <span className="t">
              <b>{t(`hrTraining.course.${c.key}`, { defaultValue: c.name })}</b>
              <span>{t(`hrTraining.audience.${c.audience}`)} · {validityWords(c, t)} · {t("hrTraining.withinDays", { count: c.dueAfterJoiningDays })}</span>
            </span>
            <button type="button" className="sec sm" data-testid={`hr-training-course-toggle-${c.key}`}
              onClick={() => { void run(() => changeHrTrainingCourse(c.key, { active: !c.active })); }}>
              {c.active ? t("hrTraining.courses.switchOff") : t("hrTraining.courses.switchOn")}
            </button>
          </div>
        ))}
        <form className="hr-form" data-testid="hr-training-course-form" style={{ display: "flex", flexDirection: "column", gap: 8 }} onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <b>{t("hrTraining.courses.add")}</b>
          <label className="lbl">{t("hrTraining.courses.key")}<input className="in mo" data-testid="hr-training-course-key" value={key} maxLength={40} onChange={(e) => setKey(e.target.value.toLowerCase())} /></label>
          <label className="lbl">{t("hrTraining.courses.name")}<input className="in" data-testid="hr-training-course-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></label>
          <label className="lbl">{t("hrTraining.courses.audience")}
            <select className="in" data-testid="hr-training-course-audience" value={audience} onChange={(e) => setAudience(e.target.value as HrTrainingAudience)}>
              {AUDIENCES.map((a) => <option key={a} value={a}>{t(`hrTraining.audience.${a}`)}</option>)}
            </select>
          </label>
          <label className="lbl">{t("hrTraining.courses.months")}<input className="in" inputMode="numeric" data-testid="hr-training-course-months" value={months} onChange={(e) => setMonths(e.target.value)} /></label>
          <label className="lbl">{t("hrTraining.courses.days")}<input className="in" inputMode="numeric" data-testid="hr-training-course-days" value={days} onChange={(e) => setDays(e.target.value)} /></label>
          <div><SubmitButton plain type="button" className="pri" data-testid="hr-training-course-save" disabled={!valid} onClick={add}>{t("hrTraining.courses.add")}</SubmitButton></div>
        </form>
        {error !== null && <p role="alert" data-testid="hr-training-courses-error" className="err">{error}</p>}
      </div>
    </DeskModal>
  );
}
