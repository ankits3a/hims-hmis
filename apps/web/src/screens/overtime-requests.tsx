import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { askOvertime, cancelMyOvertime, decideOvertime, enterOvertime, myOvertime, overtimeErrorText, overtimePeople } from "../lib/hr-overtime-api";
import { addDays } from "../../../../packages/contracts/src/attendance-view";
import { istToday, showDate } from "./hr-staff-model";
import type { HrMyOvertimeItem, HrOvertimeToDecide } from "../../../../packages/contracts/src/hr-overtime";

/**
 * #1236 HR-9 — OVERTIME on My leave: ask and see one's own requests, the decider's rows in the same "To
 * decide" list as leave, and a decider's entry for a person. The server holds every rule; the date boxes only
 * offer the days it accepts (3 back, 30 ahead) and the hours box its half-hour steps.
 */
const HOURS = Array.from({ length: 24 }, (_, i) => (i + 1) / 2);
const BACK_DAYS = 3;
const AHEAD_DAYS = 30;
const line: React.CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: "8px 0", borderTop: "1px solid var(--line, #0001)" };
const box: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 8, padding: "13px 15px" };
/** A `.pri` beside a `.sec` takes its height. */
export const PAIRED: React.CSSProperties = { height: 34, padding: "0 13px", fontSize: 12.5 };
const field: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 4 };

function useError(): [React.ReactElement | null, (e: unknown) => void, () => void] {
  const { t } = useTranslation();
  const [text, setText] = useState<string | null>(null);
  return [
    text === null ? null : <p role="alert" className="ro-alert" data-testid="overtime-error" style={{ margin: 0, flexBasis: "100%" }}>{text}</p>,
    (e) => setText(overtimeErrorText(e, t)), () => setText(null),
  ];
}

/** The date, the hours and the reason: the same three for my own request and for an entry. */
function useOvertimeFields(): { value: { onDate: string; hours: number; reason: string }; ready: boolean; clear: () => void; fields: React.ReactElement } {
  const { t } = useTranslation();
  const today = istToday();
  const [onDate, setOnDate] = useState(today);
  const [hours, setHours] = useState("1");
  const [reason, setReason] = useState("");
  return {
    value: { onDate, hours: Number(hours), reason: reason.trim() }, ready: onDate !== "" && reason.trim() !== "", clear: () => setReason(""),
    fields: (
      <>
        <label style={field}><span>{t("hrOvertime.date")}</span>
          <input type="date" required value={onDate} min={addDays(today, -BACK_DAYS)} max={addDays(today, AHEAD_DAYS)} onChange={(e) => setOnDate(e.target.value)} data-testid="overtime-date" /></label>
        <label style={field}><span>{t("hrOvertime.hours")}</span>
          <select value={hours} onChange={(e) => setHours(e.target.value)} data-testid="overtime-hours">
            {HOURS.map((h) => <option key={h} value={String(h)}>{h}</option>)}
          </select></label>
        <label style={{ ...field, flex: "1 1 220px" }}><span>{t("hrOvertime.reason")}</span>
          <input type="text" required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="overtime-reason" /></label>
      </>
    ),
  };
}

/** Ask for overtime, for a person whose job earns it; and their own requests, if there are any. */
export function MyOvertime({ onChanged }: { onChanged: () => void }): React.ReactElement | null {
  const { t } = useTranslation();
  const mine = useQuery({ queryKey: ["leave", "overtime", "mine"], queryFn: myOvertime });
  const [error, onError, clearError] = useError();
  const cancel = useMutation({ mutationFn: cancelMyOvertime, onSuccess: () => { clearError(); onChanged(); }, onError });
  const items = mine.data?.items ?? [];
  if (mine.data?.earns !== true && items.length === 0) return null;
  return (
    <>
      {mine.data?.earns === true && <AskOvertime onAsked={onChanged} />}
      {(items.length > 0 || error !== null) && (
        <section className="box" style={box} data-testid="my-overtime">
          <h2 className="tag" style={{ margin: 0 }}>{t("hrOvertime.mine")}</h2>
          {error}
          {items.map((o) => <MineRow key={o.id} o={o} busy={cancel.isPending} onCancel={() => cancel.mutate(o.id)} />)}
        </section>
      )}
    </>
  );
}

function AskOvertime({ onAsked }: { onAsked: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const f = useOvertimeFields();
  const [done, setDone] = useState(false);
  const [error, onError, clearError] = useError();
  const send = useMutation({ mutationFn: () => askOvertime(f.value), onSuccess: () => { f.clear(); setDone(true); onAsked(); }, onError });
  return (
    <form className="box" data-testid="overtime-ask" style={{ ...box, flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: 10 }}
      onSubmit={(e) => { e.preventDefault(); setDone(false); clearError(); send.mutate(); }}>
      <h2 className="tag" style={{ margin: 0, flexBasis: "100%" }}>{t("hrOvertime.ask")}</h2>
      {f.fields}
      <button type="submit" className="pri" disabled={send.isPending || !f.ready} data-testid="overtime-send">{t("myLeave.send")}</button>
      {error}
      {done && <span className="dim" role="status" data-testid="overtime-sent" style={{ flexBasis: "100%" }}>{t("myLeave.sent")}</span>}
    </form>
  );
}

function MineRow({ o, busy, onCancel }: { o: HrMyOvertimeItem; busy: boolean; onCancel: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const tone = o.status === "approved" ? "gd" : o.status === "declined" ? "bd" : "";
  return (
    <div data-testid={`my-overtime-${o.id}`} style={line}>
      <b>{showDate(o.onDate)}</b>
      <span>{t("hrOvertime.nHours", { count: o.hours })}</span>
      <span className={`pill ${tone}`} data-testid="my-overtime-status">{t(`hrOvertime.status.${o.status}`)}</span>
      {o.canCancel && <button type="button" className="sec" disabled={busy} onClick={onCancel} data-testid="my-overtime-cancel">{t("myLeave.cancel")}</button>}
      <span className="dim" style={{ flexBasis: "100%", fontSize: 13 }}>{o.reason}</span>
      {o.declineNote !== null && (
        <span style={{ flexBasis: "100%", fontSize: 13 }}>{t("myLeave.refusedBecause", { who: o.decidedBy ?? "", why: o.declineNote })}</span>
      )}
    </div>
  );
}

/** One request in "To decide". Past the third day only a refusal is left, and the row says so. */
export function DecideOvertimeRow({ r, onDone }: { r: HrOvertimeToDecide; onDone: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const [refusing, setRefusing] = useState(false);
  const [note, setNote] = useState("");
  const [error, onError] = useError();
  const decide = useMutation({ mutationFn: (v: { approve: boolean; note?: string }) => decideOvertime(r.id, v.approve, v.note), onSuccess: onDone, onError });
  return (
    <div data-testid={`decide-overtime-${r.id}`} style={line}>
      <b>{r.name}</b>
      {r.department !== null && <span className="dim">{r.department}</span>}
      <span>{t("hrOvertime.overtime")} · {showDate(r.onDate)} · {t("hrOvertime.nHours", { count: r.hours })}</span>
      <span style={{ flexBasis: "100%", fontSize: 13 }}>{t("myLeave.theirReason", { why: r.reason })}</span>
      <span className="dim" style={{ flexBasis: "100%", fontSize: 13 }}>
        {r.canApprove ? t("hrOvertime.approveBy", { date: showDate(r.approveBy) }) : t("hrOvertime.tooLate", { date: showDate(r.approveBy) })}
      </span>
      {!refusing ? (
        <span style={{ display: "flex", gap: 8 }}>
          {r.canApprove && <button type="button" className="pri" style={PAIRED} disabled={decide.isPending} onClick={() => decide.mutate({ approve: true })} data-testid="decide-overtime-approve">{t("myLeave.approve")}</button>}
          <button type="button" className="sec" disabled={decide.isPending} onClick={() => setRefusing(true)} data-testid="decide-overtime-refuse">{t("myLeave.refuse")}</button>
        </span>
      ) : (
        <span style={{ display: "flex", flexWrap: "wrap", gap: 8, flexBasis: "100%" }}>
          <input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} aria-label={t("myLeave.refuseWhy")} placeholder={t("myLeave.refuseWhy")} data-testid="decide-overtime-note" style={{ flex: "1 1 220px" }} />
          <button type="button" className="pri" style={PAIRED} disabled={decide.isPending || note.trim() === ""} onClick={() => decide.mutate({ approve: false, note: note.trim() })} data-testid="decide-overtime-refuse-send">{t("myLeave.refuseSend")}</button>
          <button type="button" className="sec" onClick={() => { setRefusing(false); setNote(""); }}>{t("myLeave.back")}</button>
        </span>
      )}
      {error}
    </div>
  );
}

/** A decider enters overtime for a person, which approves it. The people are asked for only when it is opened. */
export function EnterOvertime({ onEntered }: { onEntered: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [staffId, setStaffId] = useState("");
  const [done, setDone] = useState(false);
  const [error, onError, clearError] = useError();
  const f = useOvertimeFields();
  const people = useQuery({ queryKey: ["leave", "overtime", "people"], queryFn: overtimePeople, enabled: open });
  const enter = useMutation({ mutationFn: () => enterOvertime({ staffId, ...f.value }), onSuccess: () => { f.clear(); setStaffId(""); setDone(true); onEntered(); }, onError });
  if (!open) return <div><button type="button" className="sec" data-testid="overtime-enter-open" onClick={() => setOpen(true)}>{t("hrOvertime.enter")}</button></div>;
  const list = people.data?.items ?? [];
  return (
    <form className="box" data-testid="overtime-enter" style={{ ...box, flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: 10 }}
      onSubmit={(e) => { e.preventDefault(); setDone(false); clearError(); enter.mutate(); }}>
      <h2 className="tag" style={{ margin: 0, flexBasis: "100%" }}>{t("hrOvertime.enter")}</h2>
      {people.isError ? <p role="alert" className="ro-alert" style={{ margin: 0 }}>{t("hrOvertime.error.other")}</p>
        : people.data === undefined ? <span className="dim">{t("app.loading")}</span>
        : list.length === 0 ? <span className="dim" data-testid="overtime-enter-none">{t("hrOvertime.noPeople")}</span> : (
          <>
            <label style={{ ...field, flex: "1 1 220px" }}><span>{t("hrOvertime.person")}</span>
              <select required value={staffId} onChange={(e) => setStaffId(e.target.value)} data-testid="overtime-person">
                <option value="">{t("hrOvertime.pick")}</option>
                {list.map((p) => <option key={p.staffId} value={p.staffId}>{p.fullName} · {p.staffCode}</option>)}
              </select></label>
            {f.fields}
            <button type="submit" className="pri" style={PAIRED} disabled={enter.isPending || staffId === "" || !f.ready} data-testid="overtime-enter-save">{t("hrOvertime.enterSave")}</button>
          </>
        )}
      <button type="button" className="sec" onClick={() => { setOpen(false); setDone(false); clearError(); }}>{t("hrOvertime.close")}</button>
      {error}
      {done && <span className="dim" role="status" style={{ flexBasis: "100%" }}>{t("hrOvertime.entered")}</span>}
    </form>
  );
}
