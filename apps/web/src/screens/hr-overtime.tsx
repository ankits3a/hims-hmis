import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PaperScreen } from "../components/paper-screen";
import { ApiError } from "../lib/api";
import { downloadOvertime, overtimeMonth } from "../lib/hr-overtime-api";
import { signedDays } from "../lib/hr-leave-api";
import { dateLocale } from "../lib/date-locale";
import { addMonths } from "../../../../packages/contracts/src/attendance-view";
import { HrTabs } from "./hr-training";
import { istToday, showDate } from "./hr-staff-model";
import type { HrOvertimeRow, HrOvertimeShow } from "../../../../packages/contracts/src/hr-overtime";
import "./admin-users.css";
import "./hr-staff.css";
import "./hr-overtime.css";

/**
 * #1236 HR-9 — HR → OVERTIME: the month for the payroll team, in hours and days. Payable hours, comp-off days (signed)
 * and the reason a row pays nothing all come from the server; the CSV is the same rows. The server answers only
 * the HR head and HR & payroll, and `/auth/me` does not name roles, so anyone else is told so in one sentence.
 */
const SHOW: readonly HrOvertimeShow[] = ["approved", "waiting", "declined", "comp_off"];
const PILL: Record<HrOvertimeRow["status"], string> = {
  approved: "hr-active", requested: "hr-on_notice", declined: "hr-left",
  earned: "hr-active", taken: "hr-joining", lapsed: "hr-left", lapse_reversed: "hr-joining", adjusted: "hr-on_notice",
};

export function HrOvertime(): React.ReactElement {
  const { t } = useTranslation();
  const thisMonth = istToday().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [show, setShow] = useState<HrOvertimeShow | "">("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const h = setTimeout(() => setQ(typed.trim()), 200);
    return () => clearTimeout(h);
  }, [typed]);
  const filter = { month, q, departmentId, ...(show === "" ? {} : { show }) };
  const list = useQuery({ queryKey: ["hr", "overtime", filter], queryFn: () => overtimeMonth(filter), placeholderData: keepPreviousData, retry: false });
  const forbidden = list.error instanceof ApiError && list.error.status === 403;
  const step = (n: number): void => setMonth((m) => addMonths(m, n));
  // Requests may be entered 30 days ahead, so next month can already hold some.
  const last = addMonths(thisMonth, 1);
  const title = new Intl.DateTimeFormat(dateLocale(), { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${month}-01T12:00:00Z`));
  const rows = list.data?.rows ?? [];

  async function download(): Promise<void> {
    setFailed(false);
    try { await downloadOvertime(filter); } catch { setFailed(true); }
  }

  return (
    <PaperScreen testId="hr-overtime" style={{ padding: "18px 22px 18px", gap: 16 }}>
      <div className="au hr" style={{ display: "contents" }}>
        <div className="au-head">
          <h1>{t("hrOvertime.heading")}</h1>
          <HrTabs current="overtime" />
          <span className="au-grow" />
          {!forbidden && (
            <button type="button" className="pri" data-testid="hr-overtime-download" disabled={list.data === undefined} onClick={() => void download()}>{t("hrOvertime.download")}</button>
          )}
        </div>
        {failed && <p role="alert" className="hr-msg err" style={{ padding: 0 }}>{t("hrOvertime.downloadFailed")}</p>}

        {forbidden ? <p role="alert" className="hr-msg" data-testid="hr-overtime-forbidden">{t("hrOvertime.forbidden")}</p> : (
          <>
            <div className="au-find">
              <div className="ot-month">
                <button type="button" className="sec" data-testid="hr-overtime-prev" aria-label={t("hrOvertime.prev")} onClick={() => step(-1)}>‹</button>
                <span data-testid="hr-overtime-month">{title}</span>
                <button type="button" className="sec" data-testid="hr-overtime-next" aria-label={t("hrOvertime.next")} disabled={month >= last} onClick={() => step(1)}>›</button>
              </div>
              <div className="au-search">
                <input className="au-bare" data-testid="hr-overtime-search" type="search" autoComplete="off" aria-label={t("hrOvertime.search")}
                  placeholder={t("hrOvertime.search")} value={typed} onChange={(e) => setTyped(e.target.value)} />
              </div>
              <select className="au-role-filter" data-testid="hr-overtime-department" aria-label={t("hrStaff.department")} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                <option value="">{t("hrStaff.anyDepartment")}</option>
                {(list.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
            <div className="au-chips" role="group" aria-label={t("hrStaff.filters")}>
              {SHOW.map((s) => (
                <button key={s} type="button" className="au-chip" aria-pressed={show === s} data-testid={`hr-overtime-chip-${s}`} onClick={() => setShow((o) => (o === s ? "" : s))}>
                  {t(`hrOvertime.chip.${s}`)}
                </button>
              ))}
            </div>
            <div className="au-list box">
              {list.isError ? <p role="alert" className="hr-msg err">{t("hrOvertime.error.other")}</p>
                : list.data === undefined ? <p className="hr-msg">{t("app.loading")}</p> : (
                  <>
                    <div className="ot-grid au-colhead">
                      <span>{t("hrOvertime.col.person")}</span><span>{t("hrOvertime.col.date")}</span><span>{t("hrOvertime.col.status")}</span>
                      <span className="ot-n">{t("hrOvertime.col.asked")}</span><span className="ot-n">{t("hrOvertime.col.beyond")}</span>
                      <span className="ot-n">{t("hrOvertime.col.payable")}</span><span className="ot-n">{t("hrOvertime.col.days")}</span>
                    </div>
                    <div className="au-rows">
                      {rows.length === 0 && <p className="hr-msg">{t("hrOvertime.empty")}</p>}
                      {rows.map((r) => <Row key={r.id} r={r} />)}
                    </div>
                    <div className="au-foot" data-testid="hr-overtime-totals">
                      {t("hrOvertime.totals", {
                        hours: list.data.totals.payableHours, waiting: list.data.totals.waiting, earned: list.data.totals.compOffEarned,
                        taken: list.data.totals.compOffTaken, lapsed: list.data.totals.compOffLapsed,
                      })}
                      {(list.data.totals.compOffAdjusted ?? 0) !== 0 && t("hrOvertime.totalAdjusted", { days: signedDays(list.data.totals.compOffAdjusted) })}
                    </div>
                  </>
                )}
            </div>
          </>
        )}
      </div>
    </PaperScreen>
  );
}

/** A figure with its column's name beside it on a phone, where the column heads are hidden. */
function Num({ label, value, strong = false, testId }: { label: string; value: number | string | null; strong?: boolean; testId?: string }): React.ReactElement {
  return (
    <span className={`ot-n${value === null ? " none" : ""}`}>
      <i>{label}</i><span data-testid={testId} style={strong ? { fontWeight: 700 } : undefined}>{value ?? "–"}</span>
    </span>
  );
}

function Row({ r }: { r: HrOvertimeRow }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div className="ot-grid ot-row" data-testid={`hr-overtime-row-${r.id}`}>
      <span className="hr-cell ot-who">
        <b>{r.fullName}</b>
        <span className="au-sub">{r.staffCode}{r.departmentName === null ? "" : ` · ${r.departmentName}`}</span>
      </span>
      <span className="ot-date">{showDate(r.onDate)}</span>
      <span className="hr-cell ot-status">
        <span className={`au-pill ${PILL[r.status]}`}>{r.kind === "comp_off" ? t(`hrOvertime.compOff.${r.status}`) : t(`hrOvertime.status.${r.status}`)}</span>
        {r.why !== null && r.why !== "waiting" && <span className="au-sub">{t(`hrOvertime.why.${r.why}`)}</span>}
      </span>
      <Num label={t("hrOvertime.col.asked")} value={r.hours} />
      <Num label={t("hrOvertime.col.beyond")} value={r.workedBeyondHours} />
      <Num label={t("hrOvertime.col.payable")} value={r.payableHours} strong testId="hr-overtime-payable" />
      <Num label={t("hrOvertime.col.days")} value={r.compOffDays === null ? null : signedDays(r.compOffDays)} strong />
    </div>
  );
}
