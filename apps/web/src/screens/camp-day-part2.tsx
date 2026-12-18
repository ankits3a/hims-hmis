import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { SubmitButton } from "../components/submit-button";
import { useAuth } from "../lib/auth";
import {
  addCost, campCalls, campReport, campStock, dayWords, dispense, doctorSlots, istDayPlus, istParts, issueStock, logCall,
  rebook, receiveStock, returnStock, rupees, stockItems,
} from "../lib/camps-api";
import type { CallOutcome, WireCallRow, WireCampDetail, WireRosterRow, WireStockItem } from "../lib/camps-api";
import { errorText } from "./camps";

/**
 * MEDICAL CAMPS #1156, part 2 — the camp day's second half: medicines given from the camp's stock (D5), the
 * follow-up call list with outcomes and rebooking (D9), the stock tab (issue, receive, return, reconcile) and the
 * report (D10). The server enforces every rule; these screens say what it allows.
 */

/** D5 — give medicines to one patient out of the camp store (the pharmacist at the camp). */
export function DispenseForm({ campId, row }: { campId: string; row: WireRosterRow }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const stock = useQuery({ queryKey: ["camps", campId, "stock"], queryFn: () => campStock(campId) });
  const [lines, setLines] = useState<{ itemId: string; qty: string }[]>([{ itemId: "", qty: "" }]);
  const [error, setError] = useState<string | null>(null);
  const onHand = stock.data?.onHand ?? [];
  const ready = lines.some((l) => l.itemId !== "" && Number(l.qty) > 0);
  async function give(key: string): Promise<void> {
    setError(null);
    try {
      await dispense(row.registrationId, lines.filter((l) => l.itemId !== "" && Number(l.qty) > 0).map((l) => ({ itemId: l.itemId, qty: Number(l.qty) })), key);
      setLines([{ itemId: "", qty: "" }]);
      await qc.invalidateQueries({ queryKey: ["camps", campId] });
    } catch (e) {
      setError(errorText(e, t("camps.error")));
    }
  }
  return (
    <section className="box camps-form" data-testid="camp-dispense">
      <h3>{t("camps.give.title")}</h3>
      {row.dispensed.length > 0 ? (
        <div data-testid="camp-given">
          {row.dispensed.map((g, i) => <div key={i} className="drow">{g.itemName} × {g.qty} <span className="mo muted">{t("camps.give.batch", { no: g.batchNo })}</span></div>)}
        </div>
      ) : null}
      {onHand.length === 0 ? <p className="muted">{t("camps.give.noStock")}</p> : (
        <>
          {lines.map((l, i) => (
            <div key={i} className="camps-row">
              <select className="in" value={l.itemId} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, itemId: e.target.value } : x)))}>
                <option value="">{t("camps.give.pick")}</option>
                {onHand.map((o) => <option key={o.itemId} value={o.itemId}>{o.itemName} ({o.onHand})</option>)}
              </select>
              <input className="in mo" inputMode="numeric" style={{ maxWidth: 90 }} aria-label={t("camps.give.qty")} placeholder={t("camps.give.qty")}
                value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, "") } : x)))} />
            </div>
          ))}
          <button type="button" className="sec" onClick={() => setLines([...lines, { itemId: "", qty: "" }])}>{t("camps.give.addLine")}</button>
          {error !== null ? <p className="camps-refusal" role="alert">{error}</p> : null}
          <SubmitButton plain type="button" className="pri" disabled={!ready} onClick={give} data-testid="camp-give">{t("camps.give.save")}</SubmitButton>
        </>
      )}
    </section>
  );
}

const OUTCOMES: CallOutcome[] = ["coming", "no_answer", "call_later", "not_coming", "wrong_number", "stop_messages"];

/** D9 — the one call list: why, by when, what happened last; log an outcome or rebook. */
export function CallList({ campId, detail }: { campId: string; detail: WireCampDetail | undefined }): React.ReactElement {
  const { t } = useTranslation();
  const calls = useQuery({ queryKey: ["camps", campId, "calls"], queryFn: () => campCalls(campId), refetchInterval: 60_000 });
  const [open, setOpen] = useState<string | null>(null);
  const now = Date.now();
  return (
    <div data-testid="camp-calls">
      <p className="muted">{t("camps.calls.hint2")}</p>
      {(calls.data ?? []).length === 0 ? <p className="muted">{t("camps.calls.none")}</p> : null}
      <div className="box camps-rows">
        {(calls.data ?? []).map((c) => {
          const overdue = Date.parse(c.dueBy) < now;
          const due = istParts(c.dueBy);
          return (
            <div key={c.registrationId} className="camps-call" data-testid="camp-call-row">
              <div className="drow">
                <span className="camps-who">
                  <b>{c.name}</b>
                  <span className="muted">{c.reasons.map((r) => t(`camps.reason.${r}`)).join(" · ")}{c.flags.length > 0 ? ` — ${c.flags.map((f) => t(`camps.flag.${f}`)).join(", ")}` : ""}</span>
                  {c.lastOutcome !== null ? <span className="muted">{t("camps.calls.last", { outcome: t(`camps.outcome.${c.lastOutcome}`), n: c.attempts })}</span> : null}
                </span>
                <span className={overdue ? "pill gd" : "pill"}>{t("camps.calls.due2", { day: dayWords(due.day), time: due.time })}</span>
                {c.phone !== null ? <a className="pri" href={`tel:${c.phone}`}>{t("camps.calls.call")}</a> : null}
                <button type="button" className="sec" aria-expanded={open === c.registrationId} onClick={() => setOpen(open === c.registrationId ? null : c.registrationId)}>
                  {t("camps.calls.after")}
                </button>
              </div>
              {open === c.registrationId ? <CallOutcomeForm campId={campId} row={c} detail={detail} onDone={() => setOpen(null)} /> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CallOutcomeForm({ campId, row, detail, onDone }: { campId: string; row: WireCallRow; detail: WireCampDetail | undefined; onDone: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [outcome, setOutcome] = useState<CallOutcome>("coming");
  const [note, setNote] = useState("");
  const [later, setLater] = useState("");
  const [rebooking, setRebooking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(key: string): Promise<void> {
    setError(null);
    try {
      await logCall(row.registrationId, {
        outcome, ...(note.trim() === "" ? {} : { note: note.trim() }),
        ...(outcome === "call_later" && later !== "" ? { nextCallAt: new Date(later).toISOString() } : {}),
      }, key);
      await qc.invalidateQueries({ queryKey: ["camps", campId] });
      onDone();
    } catch (e) {
      setError(errorText(e, t("camps.error")));
    }
  }
  return (
    <div className="camps-form" data-testid="camp-call-outcome">
      <div className="camps-outcomes" role="radiogroup">
        {OUTCOMES.map((o) => (
          <button key={o} type="button" role="radio" aria-checked={outcome === o} className={outcome === o ? "pri" : "sec"} onClick={() => setOutcome(o)}>
            {t(`camps.outcome.${o}`)}
          </button>
        ))}
      </div>
      {outcome === "call_later" ? <label>{t("camps.calls.when")}<input className="in" type="datetime-local" value={later} onChange={(e) => setLater(e.target.value)} /></label> : null}
      <label>{t("camps.calls.note")}<input className="in" value={note} onChange={(e) => setNote(e.target.value)} /></label>
      {error !== null ? <p className="camps-refusal" role="alert">{error}</p> : null}
      <div className="camps-row">
        <SubmitButton plain type="button" className="pri" disabled={outcome === "call_later" && later === ""} onClick={save} data-testid="camp-call-save">{t("camps.calls.save")}</SubmitButton>
        {row.passCode !== null && can("camps.calls.work") ? (
          <button type="button" className="sec" onClick={() => setRebooking(!rebooking)}>{t("camps.calls.rebook")}</button>
        ) : null}
      </div>
      {rebooking ? <Rebook campId={campId} row={row} detail={detail} onDone={onDone} /> : null}
    </div>
  );
}

function Rebook({ campId, row, detail, onDone }: { campId: string; row: WireCallRow; detail: WireCampDetail | undefined; onDone: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const doctors = detail?.doctors ?? [];
  const [doctorId, setDoctorId] = useState(doctors.length === 1 ? doctors[0]!.doctorId : "");
  const [date, setDate] = useState(istDayPlus(1));
  const [slot, setSlot] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const slots = useQuery({ queryKey: ["camps", "slots", doctorId, date], queryFn: () => doctorSlots(doctorId, date), enabled: doctorId !== "" });
  async function save(key: string): Promise<void> {
    if (slot === null) return;
    setError(null);
    try {
      await rebook(row.registrationId, { slotStart: slot, ...(doctorId === "" ? {} : { doctorId }) }, key);
      await qc.invalidateQueries({ queryKey: ["camps", campId] });
      onDone();
    } catch (e) {
      setError(errorText(e, t("camps.error")));
    }
  }
  return (
    <div className="camps-form" data-testid="camp-rebook">
      <div className="camps-row">
        <label>{t("camps.doctor.who")}
          <select className="in" value={doctorId} onChange={(e) => { setDoctorId(e.target.value); setSlot(null); }}>
            <option value="">{t("camps.doctor.pick")}</option>
            {doctors.map((d) => <option key={d.doctorId} value={d.doctorId}>{d.displayName}</option>)}
          </select>
        </label>
        <label>{t("camps.pass.date")}<input className="in" type="date" value={date} onChange={(e) => { setDate(e.target.value); setSlot(null); }} /></label>
      </div>
      <div className="slots">
        {(slots.data ?? []).filter((s) => !s.past).map((s) => (
          <button key={s.start} type="button" className={s.booked ? "slot taken" : "slot free"} disabled={s.booked} aria-pressed={slot === s.start} onClick={() => setSlot(s.start)}>
            {istParts(s.start).time}
          </button>
        ))}
      </div>
      {error !== null ? <p className="camps-refusal" role="alert">{error}</p> : null}
      <SubmitButton plain type="button" className="pri" disabled={slot === null} onClick={save}>{t("camps.calls.rebookSave")}</SubmitButton>
    </div>
  );
}

/** D5 — the camp's medicines: issue from a pharmacy store, receive at the camp, return, receive back, reconcile. */
export function StockPanel({ campId }: { campId: string }): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const stock = useQuery({ queryKey: ["camps", campId, "stock"], queryFn: () => campStock(campId) });
  const [fromStore, setFromStore] = useState("");
  const [toStore, setToStore] = useState("");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<(WireStockItem & { qty: string })[]>([]);
  const [error, setError] = useState<string | null>(null);
  const found = useQuery({ queryKey: ["camps", campId, "stock-items", fromStore, q], queryFn: () => stockItems(campId, fromStore, q), enabled: fromStore !== "" && q.trim().length >= 2 });
  const mayMove = can("camps.dispense");
  const refresh = () => qc.invalidateQueries({ queryKey: ["camps", campId] });
  const act = (fn: (key: string) => Promise<unknown>) => async (key: string) => {
    setError(null);
    try { await fn(key); await refresh(); } catch (e) { setError(errorText(e, t("camps.error"))); }
  };
  const s = stock.data;
  return (
    <div className="camps-panel" data-testid="camp-stock">
      {error !== null ? <p className="camps-refusal" role="alert">{error}</p> : null}
      {mayMove ? (
        <section className="box camps-form">
          <h3>{t("camps.stock.issueTitle")}</h3>
          <p className="muted">{t("camps.stock.twoPeople")}</p>
          <label>{t("camps.stock.from")}
            <select className="in" value={fromStore} onChange={(e) => { setFromStore(e.target.value); setPicked([]); }}>
              <option value="">{t("camps.stock.pickStore")}</option>
              {(s?.stores ?? []).map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
            </select>
          </label>
          {fromStore !== "" ? <input className="in" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("camps.stock.search")} /> : null}
          {(found.data ?? []).map((it) => (
            <button key={it.itemId} type="button" className="drow camps-rowbtn" disabled={picked.some((p) => p.itemId === it.itemId)}
              onClick={() => setPicked([...picked, { ...it, qty: "" }])}>
              <span>{it.itemName}</span><span className="muted">{t("camps.stock.available", { n: it.available })}</span>
            </button>
          ))}
          {picked.map((p, i) => (
            <div key={p.itemId} className="camps-row">
              <span style={{ flex: 1 }}>{p.itemName}</span>
              <input className="in mo" inputMode="numeric" style={{ maxWidth: 100 }} aria-label={t("camps.give.qty")} placeholder={t("camps.give.qty")} value={p.qty}
                onChange={(e) => setPicked(picked.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, "") } : x)))} />
              <button type="button" className="sec" onClick={() => setPicked(picked.filter((_, j) => j !== i))}>{t("camps.remove")}</button>
            </div>
          ))}
          <SubmitButton plain type="button" className="pri" disabled={fromStore === "" || !picked.some((p) => Number(p.qty) > 0)} data-testid="camp-stock-issue"
            onClick={act(async (key) => {
              await issueStock(campId, { fromStoreId: fromStore, lines: picked.filter((p) => Number(p.qty) > 0).map((p) => ({ itemId: p.itemId, qty: Number(p.qty) })) }, key);
              setPicked([]); setQ("");
            })}>{t("camps.stock.issue")}</SubmitButton>
        </section>
      ) : null}
      {mayMove && s !== undefined && s.inTransit.in > 0 ? (
        <section className="box camps-form">
          <p>{t("camps.stock.toReceive", { n: s.inTransit.in })}</p>
          <SubmitButton plain type="button" className="pri" data-testid="camp-stock-receive" onClick={act((key) => receiveStock(campId, "in", key))}>{t("camps.stock.receive")}</SubmitButton>
        </section>
      ) : null}
      {mayMove && s !== undefined && s.onHand.length > 0 ? (
        <section className="box camps-form">
          <h3>{t("camps.stock.returnTitle")}</h3>
          <label>{t("camps.stock.to")}
            <select className="in" value={toStore} onChange={(e) => setToStore(e.target.value)}>
              <option value="">{t("camps.stock.pickStore")}</option>
              {s.stores.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
            </select>
          </label>
          <SubmitButton plain type="button" className="sec" disabled={toStore === ""} data-testid="camp-stock-return" onClick={act((key) => returnStock(campId, toStore, key))}>{t("camps.stock.return")}</SubmitButton>
        </section>
      ) : null}
      {mayMove && s !== undefined && s.inTransit.back > 0 ? (
        <section className="box camps-form">
          <p>{t("camps.stock.toReceiveBack", { n: s.inTransit.back })}</p>
          <SubmitButton plain type="button" className="pri" onClick={act((key) => receiveStock(campId, "back", key))}>{t("camps.stock.receiveBack")}</SubmitButton>
        </section>
      ) : null}
      <section className="box camps-form" data-testid="camp-recon">
        <h3>{t("camps.stock.reconTitle")}</h3>
        {(s?.reconciliation.lines ?? []).length === 0 ? <p className="muted">{t("camps.stock.none")}</p> : (
          <table className="tbl">
            <thead><tr><th>{t("camps.stock.col.item")}</th><th>{t("camps.stock.col.batch")}</th><th>{t("camps.stock.col.out")}</th><th>{t("camps.stock.col.given")}</th><th>{t("camps.stock.col.back")}</th><th>{t("camps.stock.col.left")}</th><th>{t("camps.stock.col.missing")}</th></tr></thead>
            <tbody>
              {s!.reconciliation.lines.map((l) => (
                <tr key={l.batchId}>
                  <td>{l.itemName}</td><td className="mo">{l.batchNo}</td><td className="mo">{l.issued}</td><td className="mo">{l.dispensed}</td>
                  <td className="mo">{l.returned}</td><td className="mo">{l.onHand}</td><td className={l.missing !== 0 ? "mo camps-refusal" : "mo"}>{l.missing}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

/** D10 — what the camp produced against what it cost. */
export function ReportPanel({ campId }: { campId: string }): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const report = useQuery({ queryKey: ["camps", campId, "report"], queryFn: () => campReport(campId) });
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const r = report.data;
  async function add(key: string): Promise<void> {
    setError(null);
    try {
      await addCost(campId, { label: label.trim(), amountPaise: Math.round(Number(amount) * 100) }, key);
      setLabel(""); setAmount("");
      await qc.invalidateQueries({ queryKey: ["camps", campId, "report"] });
    } catch (e) {
      setError(errorText(e, t("camps.error")));
    }
  }
  if (r === undefined) return <p className="muted">{t("camps.loading")}</p>;
  const cost = r.medicinesCostPaise + r.otherCostsPaise;
  const tile = (k: string, v: string, testId: string) => (
    <div className="box camps-tile" data-testid={testId}><span className="muted">{t(`camps.report.${k}`)}</span><b className="mo">{v}</b></div>
  );
  return (
    <div className="camps-panel" data-testid="camp-report">
      <div className="camps-tiles">
        {tile("registered", String(r.registered), "rep-registered")}
        {tile("highRisk", String(r.highRisk), "rep-high")}
        {tile("booked", String(r.booked), "rep-booked")}
        {tile("visited", String(r.visitedWithinPass), "rep-visited")}
        {tile(r.revenue30Final ? "revenue30" : "revenue30SoFar", rupees(r.revenue30Paise), "rep-rev30")}
        {tile(r.revenue90Final ? "revenue90" : "revenue90SoFar", rupees(r.revenue90Paise), "rep-rev90")}
        {tile("cost", rupees(cost), "rep-cost")}
      </div>
      <p className="muted">{t("camps.report.how")}</p>
      <section className="box camps-form">
        <h3>{t("camps.report.costsTitle")}</h3>
        <div className="drow camps-money"><span>{t("camps.report.medicines")}</span><span className="mo">{rupees(r.medicinesCostPaise)}</span></div>
        {r.costs.map((c) => <div key={c.id} className="drow camps-money"><span>{c.label}</span><span className="mo">{rupees(c.amountPaise)}</span></div>)}
        {can("camps.manage") ? (
          <div className="camps-row">
            <input className="in" placeholder={t("camps.report.costLabel")} value={label} onChange={(e) => setLabel(e.target.value)} />
            <input className="in mo" inputMode="decimal" style={{ maxWidth: 140 }} placeholder={t("camps.report.costAmount")} value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
            <SubmitButton plain type="button" className="sec" disabled={label.trim() === "" || !(Number(amount) > 0)} onClick={add}>{t("camps.add")}</SubmitButton>
          </div>
        ) : null}
        {error !== null ? <p className="camps-refusal" role="alert">{error}</p> : null}
      </section>
    </div>
  );
}
