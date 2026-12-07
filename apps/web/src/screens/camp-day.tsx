import { useMemo, useState } from "react";
import { useParams } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PaperScreen } from "../components/paper-screen";
import { SubmitButton } from "../components/submit-button";
import { useAuth } from "../lib/auth";
import { printDocumentHere } from "../lib/browser-print";
import {
  campCalls, campCard, campRoster, dayWords, doctorSlots, getCamp, household, issuePass, istDayPlus, istParts,
  registerAtCamp, saveConsult, saveScreening,
} from "../lib/camps-api";
import type { WireCampDetail, WireMedicine, WireRosterRow } from "../lib/camps-api";
import { errorText } from "./camps";
import "./camps.css";

/**
 * MEDICAL CAMPS #1156 — `/camps/$campId`: the camp's day, on a phone or the laptop. Three tabs:
 * Register (D2, D3's consent), Patients (screening D4, the doctor's note, the pass and slot D6, the card),
 * Calls (the high-risk list). A patient is stepped through Screen → Doctor → Pass → Print in one panel.
 */
type Tab = "register" | "patients" | "calls";

export function CampDay(): React.ReactElement {
  const { campId } = useParams({ strict: false }) as { campId: string };
  const { t } = useTranslation();
  const { can } = useAuth();
  // Chosen at render, not at mount: the permissions may arrive after the first render.
  const [picked, setTab] = useState<Tab | null>(null);
  const tab: Tab = picked ?? (can("camps.register") ? "register" : "patients");
  const [openId, setOpenId] = useState<string | null>(null);
  const detail = useQuery({ queryKey: ["camps", campId], queryFn: () => getCamp(campId) });
  const roster = useQuery({ queryKey: ["camps", campId, "roster"], queryFn: () => campRoster(campId) });

  const rows = roster.data ?? [];
  const counts = {
    registered: rows.length,
    screened: rows.filter((r) => r.screening !== null).length,
    highRisk: rows.filter((r) => r.screening?.highRisk === true).length,
    passes: rows.filter((r) => r.pass !== null).length,
  };
  const open = rows.find((r) => r.registrationId === openId) ?? null;
  const camp = detail.data?.camp;

  return (
    <PaperScreen testId="camp-day">
      <div className="camps">
        <div className="camps-head">
          <h1>{camp === undefined ? t("camps.loading") : camp.title}</h1>
          {camp !== undefined ? <span className="muted">{dayWords(camp.campDate)} · {camp.place}</span> : null}
        </div>
        <div className="camps-counts" data-testid="camp-counts">
          <span className="pill">{t("camps.count.registered", { n: counts.registered })}</span>
          <span className="pill">{t("camps.count.screened", { n: counts.screened })}</span>
          <span className={counts.highRisk > 0 ? "pill gd" : "pill"}>{t("camps.count.highRisk", { n: counts.highRisk })}</span>
          <span className="pill on">{t("camps.count.passes", { n: counts.passes })}</span>
        </div>
        <div className="seg camps-tabs" role="radiogroup">
          {can("camps.register") ? <button type="button" role="radio" aria-checked={tab === "register"} onClick={() => setTab("register")}>{t("camps.tab.register")}</button> : null}
          <button type="button" role="radio" aria-checked={tab === "patients"} onClick={() => setTab("patients")}>{t("camps.tab.patients")}</button>
          {can("camps.calls.work") ? <button type="button" role="radio" aria-checked={tab === "calls"} onClick={() => setTab("calls")}>{t("camps.tab.calls")}</button> : null}
        </div>

        {tab === "register" ? (
          <RegisterPanel campId={campId} onRegistered={(id) => { setOpenId(id); setTab("patients"); }} />
        ) : null}
        {tab === "patients" ? (
          open !== null && detail.data !== undefined
            ? <PatientPanel detail={detail.data} row={open} onClose={() => setOpenId(null)} />
            : <PatientList rows={rows} onOpen={setOpenId} />
        ) : null}
        {tab === "calls" ? <CallList campId={campId} /> : null}
      </div>
    </PaperScreen>
  );
}

function RegisterPanel({ campId, onRegistered }: { campId: string; onRegistered: (registrationId: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [age, setAge] = useState("");
  const [sex, setSex] = useState<"male" | "female" | "other" | "">("");
  const [village, setVillage] = useState("");
  const [whatsapp, setWhatsapp] = useState(false);
  const [sms, setSms] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tenDigits = phone.replace(/\D/g, "").slice(-10);
  const members = useQuery({
    queryKey: ["camps", "household", tenDigits], queryFn: () => household(tenDigits), enabled: tenDigits.length === 10,
  });

  async function register(key: string, patientId?: string, ageYears?: number, s?: "male" | "female" | "other", nm?: string): Promise<void> {
    setError(null);
    try {
      const r = await registerAtCamp(campId, {
        ...(patientId === undefined ? {} : { patientId }),
        name: nm ?? name.trim(), phone: tenDigits, ageYears: ageYears ?? Number(age), sex: s ?? (sex === "" ? "other" : sex),
        ...(village.trim() === "" ? {} : { village: village.trim() }), consent: { whatsapp, sms },
      }, key);
      await qc.invalidateQueries({ queryKey: ["camps", campId, "roster"] });
      setName(""); setAge(""); setSex(""); setPhone(""); setVillage(""); setWhatsapp(false); setSms(false);
      onRegistered(r.registration.id);
    } catch (e) {
      setError(errorText(e, t("camps.error")));
    }
  }
  const ready = tenDigits.length === 10 && name.trim() !== "" && /^\d{1,3}$/.test(age) && sex !== "";

  return (
    <div className="box camps-form" data-testid="camp-register">
      <label>{t("camps.reg.phone")}
        <input className="in mo" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" data-testid="camp-reg-phone" />
      </label>
      <div className="camps-consent">
        <p className="muted">{t("camps.reg.consentAsk")}</p>
        <label className="camps-check"><input type="checkbox" checked={whatsapp} onChange={(e) => setWhatsapp(e.target.checked)} data-testid="camp-consent-wa" />{t("camps.reg.whatsapp")}</label>
        <label className="camps-check"><input type="checkbox" checked={sms} onChange={(e) => setSms(e.target.checked)} data-testid="camp-consent-sms" />{t("camps.reg.sms")}</label>
      </div>
      {(members.data ?? []).length > 0 ? (
        <div className="camps-household" data-testid="camp-household">
          <p className="muted">{t("camps.reg.household")}</p>
          {members.data!.map((m) => (
            <div key={m.patientId} className="drow">
              <span><b>{m.name}</b> · {m.ageYears ?? "—"} {m.sex.slice(0, 1).toUpperCase()} · <span className="mo">{m.uhid}</span></span>
              <SubmitButton plain type="button" className="sec" onClick={(key) => register(key, m.patientId, m.ageYears ?? 0, (m.sex === "male" || m.sex === "female" ? m.sex : "other"), m.name)}>
                {t("camps.reg.thisPerson")}
              </SubmitButton>
            </div>
          ))}
          <p className="muted">{t("camps.reg.orNew")}</p>
        </div>
      ) : null}
      <label>{t("camps.reg.name")}<input className="in" value={name} onChange={(e) => setName(e.target.value)} data-testid="camp-reg-name" /></label>
      <div className="camps-row">
        <label>{t("camps.reg.age")}<input className="in mo" inputMode="numeric" value={age} onChange={(e) => setAge(e.target.value.replace(/\D/g, "").slice(0, 3))} data-testid="camp-reg-age" /></label>
        <div className="seg camps-sex" role="radiogroup" aria-label={t("camps.reg.sex")}>
          {(["male", "female", "other"] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={sex === s} onClick={() => setSex(s)}>{t(`camps.sex.${s}`)}</button>
          ))}
        </div>
      </div>
      <label>{t("camps.reg.village")}<input className="in" value={village} onChange={(e) => setVillage(e.target.value)} /></label>
      {error !== null ? <p className="camps-refusal" role="alert">{error}</p> : null}
      <SubmitButton plain type="button" className="pri" disabled={!ready} onClick={(key) => register(key)} data-testid="camp-reg-save">{t("camps.reg.save")}</SubmitButton>
    </div>
  );
}

function stepPills(r: WireRosterRow, t: (k: string) => string): React.ReactElement {
  return (
    <span className="camps-steps">
      <span className={r.screening === null ? "pill" : r.screening.highRisk ? "pill gd" : "pill on"}>{t("camps.step.screen")}</span>
      <span className={r.consult === null ? "pill" : "pill on"}>{t("camps.step.doctor")}</span>
      <span className={r.pass === null ? "pill" : "pill on"}>{t("camps.step.pass")}</span>
    </span>
  );
}

function PatientList({ rows, onOpen }: { rows: WireRosterRow[]; onOpen: (id: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const f = q.trim().toLowerCase();
    return [...rows].reverse().filter((r) => f === "" || r.name.toLowerCase().includes(f) || (r.phone ?? "").includes(f) || r.uhid.toLowerCase().includes(f));
  }, [rows, q]);
  return (
    <div data-testid="camp-patients">
      <input className="in" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("camps.search")} />
      {shown.length === 0 ? <p className="muted">{t("camps.noPatients")}</p> : null}
      <div className="box camps-rows">
        {shown.map((r) => (
          <button key={r.registrationId} type="button" className="drow camps-rowbtn" onClick={() => onOpen(r.registrationId)} data-testid="camp-patient-row">
            <span className="camps-who"><b>{r.name}</b><span className="mo muted">{r.uhid} · {r.phone ?? ""}</span></span>
            {stepPills(r, t)}
          </button>
        ))}
      </div>
    </div>
  );
}

const num = (v: string): number | null => (v.trim() === "" || Number.isNaN(Number(v)) ? null : Number(v));
const str = (v: number | null | undefined): string => (v === null || v === undefined ? "" : String(v));

function PatientPanel({ detail, row, onClose }: { detail: WireCampDetail; row: WireRosterRow; onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  return (
    <div className="camps-panel" data-testid="camp-patient">
      <div className="camps-head">
        <h2>{row.name} <span className="mo muted">{row.uhid}</span></h2>
        <button type="button" className="sec" onClick={onClose}>{t("camps.back")}</button>
      </div>
      {can("camps.register") ? <ScreeningForm campId={detail.camp.id} row={row} /> : null}
      {can("camps.consult") ? <ConsultForm detail={detail} row={row} /> : null}
      {can("camps.pass.issue") ? <PassForm detail={detail} row={row} /> : null}
      <PrintCard row={row} />
    </div>
  );
}

function ScreeningForm({ campId, row }: { campId: string; row: WireRosterRow }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const s = row.screening;
  const [v, setV] = useState({
    bpSystolic: str(s?.bpSystolic), bpDiastolic: str(s?.bpDiastolic), sugarMgdl: str(s?.sugarMgdl), hbGdl: str(s?.hbGdl),
    spo2: str(s?.spo2), heightCm: str(s?.heightCm), weightKg: str(s?.weightKg), visionLeft: s?.visionLeft ?? "", visionRight: s?.visionRight ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const field = (k: keyof typeof v, label: string, mode: "decimal" | "text" = "decimal") => (
    <label key={k}>{label}
      <input className="in mo" inputMode={mode} value={v[k]} onChange={(e) => { setSaved(false); setV({ ...v, [k]: e.target.value }); }} />
    </label>
  );
  async function save(): Promise<void> {
    setError(null);
    try {
      await saveScreening(row.registrationId, {
        bpSystolic: num(v.bpSystolic), bpDiastolic: num(v.bpDiastolic), sugarMgdl: num(v.sugarMgdl), hbGdl: num(v.hbGdl),
        spo2: num(v.spo2), heightCm: num(v.heightCm), weightKg: num(v.weightKg),
        visionLeft: v.visionLeft.trim() === "" ? null : v.visionLeft.trim(), visionRight: v.visionRight.trim() === "" ? null : v.visionRight.trim(),
      });
      await qc.invalidateQueries({ queryKey: ["camps", campId, "roster"] });
      setSaved(true);
    } catch (e) {
      setError(errorText(e, t("camps.error")));
    }
  }
  return (
    <section className="box camps-form" data-testid="camp-screening">
      <h3>{t("camps.screen.title")}</h3>
      <div className="camps-grid">
        {field("bpSystolic", t("camps.screen.bpSys"))}
        {field("bpDiastolic", t("camps.screen.bpDia"))}
        {field("sugarMgdl", t("camps.screen.sugar"))}
        {field("hbGdl", t("camps.screen.hb"))}
        {field("spo2", t("camps.screen.spo2"))}
        {field("heightCm", t("camps.screen.height"))}
        {field("weightKg", t("camps.screen.weight"))}
        {field("visionRight", t("camps.screen.visionRight"), "text")}
        {field("visionLeft", t("camps.screen.visionLeft"), "text")}
      </div>
      {s !== null && s.flags.length > 0 ? (
        <p className={s.highRisk ? "camps-flags warn" : "camps-flags"} data-testid="camp-flags">
          {s.highRisk ? <b>{t("camps.screen.highRisk")} </b> : null}{s.flags.map((f) => t(`camps.flag.${f}`)).join(" · ")}
        </p>
      ) : null}
      {error !== null ? <p className="camps-refusal" role="alert">{error}</p> : null}
      <SubmitButton plain type="button" className="pri" onClick={() => save()}>{saved ? t("camps.saved") : t("camps.screen.save")}</SubmitButton>
    </section>
  );
}

const BLANK_MED: WireMedicine = { name: "", dose: "", frequency: "", days: 5, qty: 5 };

function ConsultForm({ detail, row }: { detail: WireCampDetail; row: WireRosterRow }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const c = row.consult;
  const [doctorId, setDoctorId] = useState(c?.doctorId ?? (detail.doctors.length === 1 ? detail.doctors[0]!.doctorId : ""));
  const [findings, setFindings] = useState(c?.findings ?? "");
  const [advice, setAdvice] = useState(c?.advice ?? "");
  const [meds, setMeds] = useState<WireMedicine[]>(c?.medicines ?? []);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const setMed = (i: number, patch: Partial<WireMedicine>) => { setSaved(false); setMeds(meds.map((m, j) => (j === i ? { ...m, ...patch } : m))); };
  async function save(): Promise<void> {
    setError(null);
    try {
      await saveConsult(row.registrationId, {
        doctorId, findings, advice, medicines: meds.filter((m) => m.name.trim() !== ""),
      });
      await qc.invalidateQueries({ queryKey: ["camps", detail.camp.id, "roster"] });
      setSaved(true);
    } catch (e) {
      setError(errorText(e, t("camps.error")));
    }
  }
  return (
    <section className="box camps-form" data-testid="camp-consult">
      <h3>{t("camps.doctor.title")}</h3>
      <label>{t("camps.doctor.who")}
        <select className="in" value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
          <option value="">{t("camps.doctor.pick")}</option>
          {detail.doctors.map((d) => <option key={d.doctorId} value={d.doctorId}>{d.displayName}</option>)}
        </select>
      </label>
      <label>{t("camps.doctor.findings")}<textarea className="in" rows={2} value={findings} onChange={(e) => { setSaved(false); setFindings(e.target.value); }} /></label>
      <label>{t("camps.doctor.advice")}<textarea className="in" rows={2} value={advice} onChange={(e) => { setSaved(false); setAdvice(e.target.value); }} /></label>
      <h4>{t("camps.doctor.medicines")}</h4>
      {meds.map((m, i) => (
        <div key={i} className="camps-med">
          <input className="in" placeholder={t("camps.doctor.medName")} value={m.name} onChange={(e) => setMed(i, { name: e.target.value })} />
          <input className="in" placeholder={t("camps.doctor.medDose")} value={m.dose} onChange={(e) => setMed(i, { dose: e.target.value })} />
          <input className="in" placeholder={t("camps.doctor.medFreq")} value={m.frequency} onChange={(e) => setMed(i, { frequency: e.target.value })} />
          <input className="in mo" inputMode="numeric" aria-label={t("camps.doctor.medDays")} value={String(m.days)} onChange={(e) => setMed(i, { days: Number(e.target.value.replace(/\D/g, "")) || 1 })} />
          <input className="in mo" inputMode="numeric" aria-label={t("camps.doctor.medQty")} value={String(m.qty)} onChange={(e) => setMed(i, { qty: Number(e.target.value.replace(/\D/g, "")) || 1 })} />
          <button type="button" className="sec" onClick={() => setMeds(meds.filter((_, j) => j !== i))}>{t("camps.remove")}</button>
        </div>
      ))}
      <button type="button" className="sec" onClick={() => setMeds([...meds, { ...BLANK_MED }])}>{t("camps.doctor.addMed")}</button>
      {error !== null ? <p className="camps-refusal" role="alert">{error}</p> : null}
      <SubmitButton plain type="button" className="pri" disabled={doctorId === ""} onClick={() => save()}>{saved ? t("camps.saved") : t("camps.doctor.save")}</SubmitButton>
    </section>
  );
}

function PassForm({ detail, row }: { detail: WireCampDetail; row: WireRosterRow }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [doctorId, setDoctorId] = useState(row.consult?.doctorId ?? row.pass?.doctorId ?? (detail.doctors.length === 1 ? detail.doctors[0]!.doctorId : ""));
  const [date, setDate] = useState(istDayPlus(1));
  const [slot, setSlot] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const slots = useQuery({
    queryKey: ["camps", "slots", doctorId, date], queryFn: () => doctorSlots(doctorId, date),
    enabled: doctorId !== "" && /^\d{4}-\d{2}-\d{2}$/.test(date) && (row.pass === null || row.pass.slotStart === null),
  });
  async function issue(key: string): Promise<void> {
    setError(null);
    try {
      await issuePass(row.registrationId, { ...(doctorId === "" ? {} : { doctorId }), ...(slot === null ? {} : { slotStart: slot }) }, key);
      await qc.invalidateQueries({ queryKey: ["camps", detail.camp.id, "roster"] });
    } catch (e) {
      setError(errorText(e, t("camps.error")));
    }
  }
  if (row.pass !== null && row.pass.slotStart !== null) {
    const s = istParts(row.pass.slotStart);
    return (
      <section className="box camps-form camps-pass" data-testid="camp-pass">
        <h3>{t("camps.pass.title")}</h3>
        <p className="camps-code mo">{row.pass.code}</p>
        <p>{t("camps.pass.slot", { day: dayWords(s.day), time: s.time })}</p>
        <p className="muted">{t("camps.pass.validTill", { day: dayWords(istParts(row.pass.validTo).day) })}</p>
      </section>
    );
  }
  return (
    <section className="box camps-form" data-testid="camp-pass">
      <h3>{t("camps.pass.title")}</h3>
      {row.pass !== null ? <p><span className="camps-code mo">{row.pass.code}</span> · {t("camps.pass.noSlotYet")}</p> : null}
      <div className="camps-row">
        <label>{t("camps.doctor.who")}
          <select className="in" value={doctorId} onChange={(e) => { setDoctorId(e.target.value); setSlot(null); }}>
            <option value="">{t("camps.doctor.pick")}</option>
            {detail.doctors.map((d) => <option key={d.doctorId} value={d.doctorId}>{d.displayName}</option>)}
          </select>
        </label>
        <label>{t("camps.pass.date")}<input className="in" type="date" value={date} onChange={(e) => { setDate(e.target.value); setSlot(null); }} /></label>
      </div>
      <div className="slots" data-testid="camp-slots">
        {(slots.data ?? []).filter((s) => !s.past).map((s) => (
          <button
            key={s.start} type="button" className={s.booked ? "slot taken" : "slot free"} disabled={s.booked} aria-pressed={slot === s.start}
            onClick={() => setSlot(s.start)}
          >{istParts(s.start).time}</button>
        ))}
      </div>
      {slots.data !== undefined && slots.data.filter((s) => !s.past && !s.booked).length === 0 ? <p className="muted">{t("camps.pass.noSlots")}</p> : null}
      {error !== null ? <p className="camps-refusal" role="alert">{error}</p> : null}
      <SubmitButton plain type="button" className="pri" disabled={doctorId === ""} onClick={issue} data-testid="camp-pass-issue">
        {slot === null ? t("camps.pass.issueNoSlot") : t("camps.pass.issue")}
      </SubmitButton>
    </section>
  );
}

function PrintCard({ row }: { row: WireRosterRow }): React.ReactElement {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  async function print(paper: "thermal" | "a4"): Promise<void> {
    setError(null);
    try {
      const doc = await campCard(row.registrationId, paper);
      const outcome = await printDocumentHere(doc);
      if (outcome === "refused") setError(t("camps.print.refused"));
    } catch (e) {
      setError(errorText(e, t("camps.error")));
    }
  }
  return (
    <section className="box camps-form" data-testid="camp-print">
      <h3>{t("camps.print.title")}</h3>
      {row.pass === null ? <p className="muted">{t("camps.print.noPass")}</p> : null}
      <div className="camps-row">
        <SubmitButton plain type="button" className="pri" onClick={() => print("thermal")} data-testid="camp-print-thermal">{t("camps.print.thermal")}</SubmitButton>
        <SubmitButton plain type="button" className="sec" onClick={() => print("a4")} data-testid="camp-print-a4">{t("camps.print.a4")}</SubmitButton>
      </div>
      {error !== null ? <p className="camps-refusal" role="alert">{error}</p> : null}
    </section>
  );
}

function CallList({ campId }: { campId: string }): React.ReactElement {
  const { t } = useTranslation();
  const calls = useQuery({ queryKey: ["camps", campId, "calls"], queryFn: () => campCalls(campId), refetchInterval: 60_000 });
  const now = Date.now();
  return (
    <div data-testid="camp-calls">
      <p className="muted">{t("camps.calls.hint")}</p>
      {(calls.data ?? []).length === 0 ? <p className="muted">{t("camps.calls.none")}</p> : null}
      <div className="box camps-rows">
        {(calls.data ?? []).map((c) => {
          const due = istParts(c.dueBy);
          const overdue = Date.parse(c.dueBy) < now;
          return (
            <div key={c.registrationId} className="drow">
              <span className="camps-who"><b>{c.name}</b><span className="muted">{c.flags.map((f) => t(`camps.flag.${f}`)).join(" · ")}</span></span>
              <span className={overdue ? "pill gd" : "pill"}>{t("camps.calls.due", { time: due.time })}</span>
              {c.phone !== null ? <a className="pri" href={`tel:${c.phone}`}>{t("camps.calls.call")}</a> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
