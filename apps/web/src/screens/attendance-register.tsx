import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { addDays, addMonths, dayNotes, dayWord, isLateDay, monthDays, monthOf, weekOf } from "../../../../packages/contracts/src/attendance-view";
import { PaperScreen } from "../components/paper-screen";
import { todayIst } from "../lib/opd-api";
import { downloadRegister, downloadYear, readPerson, readRegister, readYear } from "../lib/attendance-register-api";
import type { DayNote, DayWord } from "../../../../packages/contracts/src/attendance-view";
import type { TFunction } from "i18next";
import type { RegisterFilter, WireRegisterDay, WireRegisterPerson, WireTotals, WireYearPerson } from "../lib/attendance-register-api";

/**
 * ═══ ATTENDANCE (#1175, owner 2026-12-10) — THE REGISTER FOR HR & PAYROLL ═══
 *
 * Everyone on the attendance machine's list, by Day, Week, Month or Year, with check-in, check-out,
 * hours and the minutes late. The server decides who may read it (`attendance.all.read`: HR & payroll,
 * the owner, the MS, the committee) and audits every read and every download; this screen only draws.
 *
 * Ruling 4: a manager never reads "Partial". A short day shows what happened — "12 Min late",
 * "1 hr 5 Min late", "40 Min early", "One punch" — and "Short day" only when nothing else is known.
 * A person's OWN screens (the staff app) are a different shape and unchanged: words, no times.
 */
type View = "day" | "week" | "month" | "year";
const VIEWS: readonly View[] = ["day", "week", "month", "year"];
const PAGE = 100;

/** The period on screen: the dates the register reads, or the year. */
function periodOf(view: View, anchor: string): { from: string; to: string; year: number } {
  if (view === "day") return { from: anchor, to: anchor, year: Number(anchor.slice(0, 4)) };
  if (view === "week") { const w = weekOf(anchor); return { from: w[0]!, to: w[6]!, year: Number(anchor.slice(0, 4)) }; }
  if (view === "month") { const d = monthDays(monthOf(anchor)); return { from: d[0]!, to: d[d.length - 1]!, year: Number(anchor.slice(0, 4)) }; }
  return { from: `${anchor.slice(0, 4)}-01-01`, to: `${anchor.slice(0, 4)}-12-31`, year: Number(anchor.slice(0, 4)) };
}
function stepAnchor(view: View, anchor: string, dir: 1 | -1): string {
  if (view === "day") return addDays(anchor, dir);
  if (view === "week") return addDays(anchor, 7 * dir);
  if (view === "month") return `${addMonths(monthOf(anchor), dir)}-01`;
  return `${String(Number(anchor.slice(0, 4)) + dir)}-01-01`;
}
/** The register never asks past today: nothing is stored for tomorrow. */
const clip = (to: string, today: string): string => (to > today ? today : to);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dayLabel = (date: string): string => `${String(Number(date.slice(8)))} ${MONTHS[Number(date.slice(5, 7)) - 1]!} ${date.slice(0, 4)}`;
const weekdayOf = (date: string): string => WEEKDAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7]!;

export function noteText(t: TFunction, n: DayNote): string {
  if (n.kind === "late_flag") return t("attendanceRegister.note.lateFlag");
  if (n.kind === "one_punch") return t("attendanceRegister.note.onePunch");
  if (n.kind === "short") return t("attendanceRegister.note.short");
  const k = n.hours === 0 ? "M" : n.minutes === 0 ? "H" : "HM";
  return t(`attendanceRegister.note.${n.kind}${k}`, { h: n.hours, m: n.minutes });
}
function spanText(t: TFunction, minutes: number): string {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h === 0 ? t("attendanceRegister.span.M", { m }) : m === 0 ? t("attendanceRegister.span.H", { h }) : t("attendanceRegister.span.HM", { h, m });
}
const WORD_COLOUR: Record<DayWord, string> = { present: "var(--green)", absent: "var(--red)", leave: "var(--blue)", off: "var(--faint)", partial: "var(--gold)", unknown: "var(--faint)" };

/** One day as a manager reads it: the word (never "Partial"), then the notes. */
function DayNotesLine({ d }: { d: Pick<WireRegisterDay, "word" | "status" | "lateMinutes" | "earlyMinutes" | "lateKnown"> }): React.ReactElement {
  const { t } = useTranslation();
  const notes = dayNotes(d);
  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", gap: "2px 8px", alignItems: "baseline" }}>
      {d.word !== "partial" && <span style={{ fontWeight: 600, color: WORD_COLOUR[d.word] }}>{t(`attendanceRegister.word.${d.word}`)}</span>}
      {notes.map((n, i) => <span key={i} style={{ fontWeight: 600, color: n.kind === "short" || n.kind === "one_punch" ? "var(--gold)" : "var(--red)" }}>{noteText(t, n)}</span>)}
    </span>
  );
}

export function AttendanceRegister(): React.ReactElement {
  const { t } = useTranslation();
  const today = todayIst();
  const [view, setView] = useState<View>("day");
  const [anchor, setAnchor] = useState(today);
  const [dept, setDept] = useState("");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [person, setPerson] = useState<{ pin: string; name: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const period = periodOf(view, anchor);
  const filter: RegisterFilter = { ...(dept === "" ? {} : { dept }), ...(q.trim() === "" ? {} : { q: q.trim() }) };

  const register = useQuery({
    queryKey: ["attendance", "register", period.from, clip(period.to, today), dept, q.trim()],
    queryFn: () => readRegister(period.from, clip(period.to, today), filter),
    enabled: view !== "year" && period.from <= today,
    placeholderData: keepPreviousData,
  });
  const year = useQuery({
    queryKey: ["attendance", "year", period.year, dept, q.trim()],
    queryFn: () => readYear(period.year, filter),
    enabled: view === "year",
    placeholderData: keepPreviousData,
  });
  const depts = (view === "year" ? year.data?.depts : register.data?.depts) ?? [];
  const canNext = stepAnchor(view, anchor, 1) <= today;
  const title = view === "day" ? `${weekdayOf(anchor)} ${dayLabel(anchor)}`
    : view === "week" ? `${dayLabel(period.from)} – ${dayLabel(period.to)}`
    : view === "month" ? `${MONTHS[Number(anchor.slice(5, 7)) - 1]!} ${anchor.slice(0, 4)}` : String(period.year);

  async function download(): Promise<void> {
    setFailed(null);
    try {
      if (view === "year") await downloadYear(period.year, filter);
      else await downloadRegister(period.from, clip(period.to, today), filter);
    } catch { setFailed(t("attendanceRegister.downloadFailed")); }
  }

  const error = view === "year" ? year.isError : register.isError;
  return (
    <PaperScreen testId="attendance-register" style={{ padding: "16px clamp(16px, 3vw, 22px) 24px", gap: 12, overflowY: "auto" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "4px 12px" }}>
        <h1 style={{ margin: 0, fontSize: 20 }}>{t("attendanceRegister.heading")}</h1>
        <span style={{ fontSize: 12, color: "var(--dim)" }}>{t("attendanceRegister.sub")}</span>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <div role="tablist" aria-label={t("attendanceRegister.heading")} style={{ display: "flex", gap: 6 }}>
          {VIEWS.map((k) => (
            <button key={k} type="button" role="tab" aria-selected={k === view} data-testid={`att-reg-tab-${k}`}
              className={k === view ? "pri" : "sec"} style={{ height: 34, padding: "0 14px", fontSize: 12.5 }}
              onClick={() => { setView(k); setShown(PAGE); }}>
              {t(`attendanceRegister.tab.${k}`)}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <button type="button" className="sec" data-testid="att-reg-prev" aria-label={t("attendanceRegister.prev")} style={{ height: 34, width: 34 }} onClick={() => setAnchor(stepAnchor(view, anchor, -1))}>‹</button>
          <span data-testid="att-reg-period" style={{ fontWeight: 600, fontSize: 13.5, minWidth: 150, textAlign: "center" }}>{title}</span>
          <button type="button" className="sec" data-testid="att-reg-next" aria-label={t("attendanceRegister.next")} style={{ height: 34, width: 34 }} disabled={!canNext} onClick={() => setAnchor(stepAnchor(view, anchor, 1))}>›</button>
          {view === "day" && (
            <input type="date" className="in" data-testid="att-reg-date" aria-label={t("attendanceRegister.date")} max={today} value={anchor}
              style={{ height: 34, fontSize: 12.5 }} onChange={(e) => { if (e.target.value !== "" && e.target.value <= today) setAnchor(e.target.value); }} />
          )}
        </div>
        <select className="in" data-testid="att-reg-dept" aria-label={t("attendanceRegister.dept")} value={dept} style={{ height: 34, fontSize: 12.5, maxWidth: 220 }}
          onChange={(e) => { setDept(e.target.value); setShown(PAGE); }}>
          <option value="">{t("attendanceRegister.allDepts")}</option>
          {depts.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <input className="in" data-testid="att-reg-search" aria-label={t("attendanceRegister.search")} placeholder={t("attendanceRegister.search")} value={q}
          style={{ height: 34, fontSize: 12.5, width: 200 }} onChange={(e) => { setQ(e.target.value); setShown(PAGE); }} />
        {view !== "day" && (
          <button type="button" className="sec" data-testid="att-reg-download" style={{ height: 34, padding: "0 14px", fontSize: 12.5, marginLeft: "auto" }} onClick={() => { void download(); }}>
            {t("attendanceRegister.download")}
          </button>
        )}
      </div>
      {failed !== null && <p role="alert" data-testid="att-reg-failed" style={{ margin: 0, color: "var(--red)", fontSize: 12.5 }}>{failed}</p>}
      {error && <p role="alert" data-testid="att-reg-error" style={{ margin: 0, color: "var(--red)", fontSize: 12.5 }}>{t("attendanceRegister.cannotRead")}</p>}

      {view === "day" && register.data !== undefined && (
        <DayTable people={register.data.people} date={anchor} shown={shown} onMore={() => setShown((n) => n + PAGE * 5)} onOpen={setPerson} />
      )}
      {(view === "week" || view === "month") && register.data !== undefined && (
        <GridTable people={register.data.people} dates={monthOrWeekDates(view, anchor, today)} shown={shown} onMore={() => setShown((n) => n + PAGE * 5)} onOpen={setPerson} />
      )}
      {view === "year" && year.data !== undefined && (
        <YearTable people={year.data.people} year={period.year} shown={shown} onMore={() => setShown((n) => n + PAGE * 5)} onOpen={setPerson} />
      )}
      {person !== null && <PersonPanel pin={person.pin} name={person.name} today={today} onClose={() => setPerson(null)} />}
    </PaperScreen>
  );
}

function monthOrWeekDates(view: "week" | "month", anchor: string, today: string): string[] {
  const all = view === "week" ? weekOf(anchor) : monthDays(monthOf(anchor));
  return all.filter((d) => d <= today);
}

const th: React.CSSProperties = { textAlign: "left", fontSize: 11.5, fontWeight: 600, color: "var(--dim)", padding: "8px 10px", borderBottom: "1px solid var(--line)", whiteSpace: "nowrap", background: "var(--card)", position: "sticky", top: 0 };
const td: React.CSSProperties = { fontSize: 12.5, padding: "7px 10px", borderBottom: "1px solid var(--line)", verticalAlign: "top", whiteSpace: "nowrap" };
const num: React.CSSProperties = { ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" };

function NameCell({ p, onOpen }: { p: { pin: string; name: string; dept: string | null; post: string | null; hasLogin: boolean }; onOpen: (x: { pin: string; name: string }) => void }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <td style={{ ...td, position: "sticky", left: 0, background: "var(--card)", maxWidth: 240 }}>
      <button type="button" data-testid={`att-reg-open-${p.pin}`} onClick={() => onOpen({ pin: p.pin, name: p.name })}
        style={{ all: "unset", cursor: "pointer", display: "flex", flexDirection: "column", minWidth: 0 }}>
        <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", textDecoration: "underline", textDecorationColor: "var(--line)" }}>{p.name}</span>
        <span style={{ fontSize: 11, color: "var(--dim)", overflow: "hidden", textOverflow: "ellipsis" }}>
          {[p.dept, p.post, `#${p.pin}`, p.hasLogin ? null : t("attendanceRegister.noLogin")].filter((x) => x !== null && x !== "").join(" · ")}
        </span>
      </button>
    </td>
  );
}
function More({ total, shown, onMore }: { total: number; shown: number; onMore: () => void }): React.ReactElement | null {
  const { t } = useTranslation();
  if (total <= shown) return null;
  return <button type="button" className="sec" data-testid="att-reg-more" style={{ height: 32, alignSelf: "flex-start", fontSize: 12.5, padding: "0 12px" }} onClick={onMore}>{t("attendanceRegister.more", { shown, total })}</button>;
}
function Empty(): React.ReactElement {
  const { t } = useTranslation();
  return <p data-testid="att-reg-empty" style={{ margin: 0, fontSize: 12.5, color: "var(--dim)" }}>{t("attendanceRegister.empty")}</p>;
}
const hoursText = (h: number | null): string => (h === null ? "" : `${String(Math.round(h * 10) / 10)} h`);

function DayTable({ people, date, shown, onMore, onOpen }: { people: WireRegisterPerson[]; date: string; shown: number; onMore: () => void; onOpen: (x: { pin: string; name: string }) => void }): React.ReactElement {
  const { t } = useTranslation();
  if (people.length === 0) return <Empty />;
  return (
    <>
      <span data-testid="att-reg-total" style={{ fontSize: 12, color: "var(--dim)" }}>{t("attendanceRegister.people", { total: people.length })}</span>
      <div className="box" style={{ padding: 0, overflow: "auto", maxHeight: "70vh" }}>
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr>
            <th style={{ ...th, left: 0, zIndex: 1 }}>{t("attendanceRegister.col.name")}</th>
            <th style={th}>{t("attendanceRegister.col.day")}</th>
            <th style={{ ...th, textAlign: "right" }}>{t("attendanceRegister.col.in")}</th>
            <th style={{ ...th, textAlign: "right" }}>{t("attendanceRegister.col.out")}</th>
            <th style={{ ...th, textAlign: "right" }}>{t("attendanceRegister.col.hours")}</th>
          </tr></thead>
          <tbody>
            {people.slice(0, shown).map((p) => {
              const d = p.days.find((x) => x.date === date);
              return (
                <tr key={p.pin} data-testid={`att-reg-row-${p.pin}`}>
                  <NameCell p={p} onOpen={onOpen} />
                  <td style={td}>{d === undefined ? <span style={{ color: "var(--faint)" }}>—</span> : <DayNotesLine d={d} />}</td>
                  <td style={num}>{d?.firstIn ?? ""}</td>
                  <td style={num}>{d?.lastOut ?? ""}</td>
                  <td style={num}>{hoursText(d?.hours ?? null)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <More total={people.length} shown={shown} onMore={onMore} />
    </>
  );
}

function TotalsCells({ x }: { x: WireTotals }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <>
      <td style={num}>{x.present}</td><td style={num}>{x.absent}</td><td style={num}>{x.leave}</td><td style={num}>{x.off}</td><td style={num}>{x.short}</td>
      <td style={num}>{x.lateDays === 0 ? "0" : `${String(x.lateDays)} · ${spanText(t, x.lateMinutes)}`}</td>
      <td style={num}>{hoursText(x.hours)}</td>
    </>
  );
}
function TotalsHead(): React.ReactElement {
  const { t } = useTranslation();
  return (
    <>
      {(["present", "absent", "leave", "off", "short", "late", "hours"] as const).map((k) => <th key={k} style={{ ...th, textAlign: "right" }}>{t(`attendanceRegister.col.${k}`)}</th>)}
    </>
  );
}

function GridTable({ people, dates, shown, onMore, onOpen }: { people: WireRegisterPerson[]; dates: string[]; shown: number; onMore: () => void; onOpen: (x: { pin: string; name: string }) => void }): React.ReactElement {
  const { t } = useTranslation();
  if (people.length === 0) return <Empty />;
  return (
    <>
      <span data-testid="att-reg-total" style={{ fontSize: 12, color: "var(--dim)" }}>{t("attendanceRegister.people", { total: people.length })}</span>
      <div className="box" style={{ padding: 0, overflow: "auto", maxHeight: "70vh" }}>
        <table style={{ borderCollapse: "collapse" }}>
          <thead><tr>
            <th style={{ ...th, left: 0, zIndex: 1 }}>{t("attendanceRegister.col.name")}</th>
            {dates.map((d) => <th key={d} style={{ ...th, textAlign: "center" }}>{weekdayOf(d)} {String(Number(d.slice(8)))}</th>)}
            <TotalsHead />
          </tr></thead>
          <tbody>
            {people.slice(0, shown).map((p) => {
              const byDate = new Map(p.days.map((d) => [d.date, d] as const));
              return (
                <tr key={p.pin} data-testid={`att-reg-row-${p.pin}`}>
                  <NameCell p={p} onOpen={onOpen} />
                  {dates.map((date) => {
                    const d = byDate.get(date);
                    return (
                      <td key={date} data-testid={`att-reg-cell-${p.pin}-${date}`} style={{ ...td, fontSize: 11.5, textAlign: "center", minWidth: 92 }}>
                        {d === undefined ? <span style={{ color: "var(--faint)" }}>—</span> : (
                          <span style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
                            {d.firstIn !== null && <span style={{ fontVariantNumeric: "tabular-nums" }}>{d.firstIn}{d.lastOut !== null ? `–${d.lastOut}` : ""}</span>}
                            <DayNotesLine d={d} />
                          </span>
                        )}
                      </td>
                    );
                  })}
                  <TotalsCells x={p.totals} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <More total={people.length} shown={shown} onMore={onMore} />
    </>
  );
}

function YearTable({ people, year, shown, onMore, onOpen }: { people: WireYearPerson[]; year: number; shown: number; onMore: () => void; onOpen: (x: { pin: string; name: string }) => void }): React.ReactElement {
  const { t } = useTranslation();
  if (people.length === 0) return <Empty />;
  return (
    <>
      <span data-testid="att-reg-total" style={{ fontSize: 12, color: "var(--dim)" }}>{t("attendanceRegister.yearHint", { year })}</span>
      <div className="box" style={{ padding: 0, overflow: "auto", maxHeight: "70vh" }}>
        <table style={{ borderCollapse: "collapse" }}>
          <thead><tr>
            <th style={{ ...th, left: 0, zIndex: 1 }}>{t("attendanceRegister.col.name")}</th>
            {MONTHS.map((m) => <th key={m} style={{ ...th, textAlign: "center" }}>{m}</th>)}
            <TotalsHead />
          </tr></thead>
          <tbody>
            {people.slice(0, shown).map((p) => (
              <tr key={p.pin} data-testid={`att-reg-year-${p.pin}`}>
                <NameCell p={p} onOpen={onOpen} />
                {p.months.map((m) => (
                  <td key={m.month} style={{ ...td, textAlign: "center", fontSize: 11.5 }}>
                    <span style={{ display: "flex", flexDirection: "column" }}>
                      <span style={{ fontWeight: 600 }}>{m.present}</span>
                      {m.lateDays > 0 && <span style={{ color: "var(--red)" }}>{t("attendanceRegister.lateDays", { days: m.lateDays })}</span>}
                    </span>
                  </td>
                ))}
                <TotalsCells x={p.totals} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <More total={people.length} shown={shown} onMore={onMore} />
    </>
  );
}

/* ═══ one person, opened from a row: Week, Month or Year with times (the 366-day read, #1175 D6) ═══ */

function PersonPanel({ pin, name, today, onClose }: { pin: string; name: string; today: string; onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const [view, setView] = useState<Exclude<View, "day">>("month");
  const [anchor, setAnchor] = useState(today);
  const period = periodOf(view, anchor);
  const read = useQuery({
    queryKey: ["attendance", "person", pin, period.from, clip(period.to, today)],
    queryFn: () => readPerson(pin, period.from, clip(period.to, today)),
    placeholderData: keepPreviousData,
  });
  const days = useMemo(() => (read.data?.days ?? []).map((d) => ({
    ...d, word: dayWord(d.status, d.firstIn !== null), hours: d.hoursWorked,
  })), [read.data]);
  const title = view === "week" ? `${dayLabel(period.from)} – ${dayLabel(period.to)}` : view === "month" ? `${MONTHS[Number(anchor.slice(5, 7)) - 1]!} ${anchor.slice(0, 4)}` : String(period.year);
  return (
    <div role="dialog" aria-label={name} data-testid="att-person-panel" className="box"
      style={{ position: "fixed", top: 0, right: 0, bottom: 0, width: "min(560px, 100vw)", zIndex: 50, padding: 16, display: "flex", flexDirection: "column", gap: 10, overflowY: "auto", boxShadow: "0 0 24px rgba(0,0,0,.18)", borderRadius: 0 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 17, flex: 1 }}>{read.data?.person.name ?? name}</h2>
        <button type="button" className="sec" data-testid="att-person-close" style={{ height: 30, padding: "0 12px", fontSize: 12 }} onClick={onClose}>{t("attendanceRegister.close")}</button>
      </div>
      {read.data !== undefined && <span style={{ fontSize: 11.5, color: "var(--dim)" }}>{[read.data.person.dept, read.data.person.post, `#${pin}`].filter((x) => x !== null).join(" · ")}</span>}
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        {(["week", "month", "year"] as const).map((k) => (
          <button key={k} type="button" data-testid={`att-person-tab-${k}`} className={k === view ? "pri" : "sec"} style={{ height: 30, padding: "0 12px", fontSize: 12 }} onClick={() => setView(k)}>{t(`attendanceRegister.tab.${k}`)}</button>
        ))}
        <button type="button" className="sec" aria-label={t("attendanceRegister.prev")} style={{ height: 30, width: 30 }} onClick={() => setAnchor(stepAnchor(view, anchor, -1))}>‹</button>
        <span style={{ fontWeight: 600, fontSize: 12.5 }}>{title}</span>
        <button type="button" className="sec" aria-label={t("attendanceRegister.next")} style={{ height: 30, width: 30 }} disabled={stepAnchor(view, anchor, 1) > today} onClick={() => setAnchor(stepAnchor(view, anchor, 1))}>›</button>
      </div>
      {read.isError && <p role="alert" style={{ margin: 0, color: "var(--red)", fontSize: 12.5 }}>{t("attendanceRegister.cannotRead")}</p>}
      {read.data !== undefined && view !== "year" && (
        days.length === 0 ? <Empty /> : (
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead><tr>
              <th style={th}>{t("attendanceRegister.col.date")}</th><th style={th}>{t("attendanceRegister.col.day")}</th>
              <th style={{ ...th, textAlign: "right" }}>{t("attendanceRegister.col.in")}</th><th style={{ ...th, textAlign: "right" }}>{t("attendanceRegister.col.out")}</th><th style={{ ...th, textAlign: "right" }}>{t("attendanceRegister.col.hours")}</th>
            </tr></thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.date} data-testid={`att-person-day-${d.date}`}>
                  <td style={td}>{weekdayOf(d.date)} {dayLabel(d.date)}</td>
                  <td style={td}><DayNotesLine d={d} /></td>
                  <td style={num}>{d.firstIn ?? ""}</td><td style={num}>{d.lastOut ?? ""}</td><td style={num}>{hoursText(d.hours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      )}
      {read.data !== undefined && view === "year" && <PersonYear days={days} year={period.year} />}
    </div>
  );
}

function PersonYear({ days, year }: { days: readonly { date: string; word: DayWord; status: string; lateMinutes: number | null; lateKnown?: boolean; hours: number | null }[]; year: number }): React.ReactElement {
  const { t } = useTranslation();
  const rows = MONTHS.map((label, i) => {
    const month = `${String(year)}-${String(i + 1).padStart(2, "0")}`;
    const inMonth = days.filter((d) => d.date.startsWith(month));
    const x = { present: 0, absent: 0, leave: 0, off: 0, short: 0, lateDays: 0, lateMinutes: 0, hours: 0 };
    for (const d of inMonth) {
      if (d.word === "partial") x.short += 1; else if (d.word !== "unknown") x[d.word] += 1;
      // #1229 D8: minutes past the grace, or the machine's "late" when HMIS cannot judge — as the server counts.
      if (isLateDay(d)) x.lateDays += 1;
      x.lateMinutes += d.lateMinutes ?? 0;
      x.hours += d.hours ?? 0;
    }
    return { label, month, x };
  });
  return (
    <table style={{ borderCollapse: "collapse", width: "100%" }}>
      <thead><tr>
        <th style={th}>{t("attendanceRegister.col.month")}</th>
        {(["present", "absent", "leave", "off", "short", "late", "hours"] as const).map((k) => <th key={k} style={{ ...th, textAlign: "right" }}>{t(`attendanceRegister.col.${k}`)}</th>)}
      </tr></thead>
      <tbody>
        {rows.map(({ label, month, x }) => (
          <tr key={month} data-testid={`att-person-month-${month}`}>
            <td style={td}>{label} {String(year)}</td>
            <td style={num}>{x.present}</td><td style={num}>{x.absent}</td><td style={num}>{x.leave}</td><td style={num}>{x.off}</td><td style={num}>{x.short}</td>
            <td style={num}>{x.lateDays === 0 ? "0" : `${String(x.lateDays)} · ${spanText(t, x.lateMinutes)}`}</td>
            <td style={num}>{hoursText(Math.round(x.hours * 100) / 100)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
