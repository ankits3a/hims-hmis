import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { PhotoCapture } from "../components/photo-capture";
import { QrScan, cameraScanPossible } from "../components/qr-scan";
import { SubmitButton } from "../components/submit-button";
import { ApiError } from "../lib/api";
import {
  addAssetDetails, addRegulatorPaper, closeAssetRepair, disposalBuyers, disposeCondemned, openAssetRepair, proposeAssetTransfer, proposeCondemnation,
  reportAssetFault, withdrawUnit, writeOffLoss,
} from "../lib/assets-api";
import { listAllShelves, myShelves, storesErrorCode } from "../lib/stores-api";
import type { DisposeBody } from "../lib/assets-api";
import type {
  StoresAssetStatus, StoresCondemnationReason, StoresCondemnationStatus, StoresDueWord, WireAssetEvent, WireAssetLookup, WireAssetNext, WireCondemnation,
  WireStoresShelf,
} from "@hmis/contracts";
import "./stores-assets.css";

/**
 * #1154 (phase 2, slice R9) — THE ASSETS KIT: the pieces every assets screen shares. Words and tones for a unit's state,
 * the scan box (camera, or the typed last four), the line that says what happened, and each S4 act's sheet with its
 * labels above the boxes: report a fault, add details, log a repair, move to another place, withdraw, the regulator's
 * paper, ask to scrap, sell or hand over for scrap, write off a loss. Every act is the S4 intent it was
 * (`lib/assets-api.ts`); only the surface changed. `ScanOrType` keeps its old face for the pick and receive screens.
 */

/* ═══════════════════════════════ words, days, tones ═══════════════════════════════ */

/** "20 Nov 2026" (English) / the same in Hindi. */
export function assetDay(d: string, lang: string): string {
  return new Date(`${d}T00:00:00+05:30`).toLocaleDateString(lang === "hi" ? "hi-IN" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}
/** The IST day of an instant ("2026-11-20"). */
export const istDay = (iso: string): string => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
export const money = (paise: number): string => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

export type Tone = "gr" | "gd" | "rd" | "";
/** Colour is state only: pine in use, gold needs a hand, red missing or late back. */
export function statusTone(s: StoresAssetStatus): Tone {
  if (s === "in_use") return "gr";
  if (s === "under_repair" || s === "out_repair") return "gd";
  if (s === "missing" || s === "overdue") return "rd";
  return "";
}
export function dueTone(w: StoresDueWord): Tone { return w === "overdue" ? "rd" : w === "due_soon" ? "gd" : ""; }

/** A unit's state word, the tint repeating it (never a colour alone). */
export function StatusPill({ status }: { status: StoresAssetStatus }): React.ReactElement {
  const { t } = useTranslation();
  return <span className={`sa-pill ${statusTone(status)}`} data-status={status}>{t(`stores.assets.status.${status}`)}</span>;
}
export function DuePill({ w }: { w: StoresDueWord }): React.ReactElement {
  const { t } = useTranslation();
  return <span className={`sa-pill ${dueTone(w)}`} data-due={w}>{t(`stores.assets.due.${w}`)}</span>;
}

/** Days from today (IST) to a day; negative when it is past. */
export function daysTo(day: string, now: Date = new Date()): number {
  return Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${istDay(now.toISOString())}T00:00:00Z`)) / 86_400_000);
}
/** The words for what falls due next: "Calibration due in 6 days", "Warranty ended" (the server's word sets the tone). */
export function dueWords(t: TFunction, next: WireAssetNext): string {
  if (next.word === "due_soon") {
    const d = daysTo(next.date);
    if (d > 0 && d <= 60) return t(`stores.asset.dueIn.${next.what}`, { count: d });
  }
  return t(`stores.asset.due.${next.what}.${next.word === "overdue" ? "overdue" : "soon"}`);
}

/** The tag number with its last four in bold (what a person types to find it). */
export function TagNo({ tagNo }: { tagNo: string }): React.ReactElement {
  return <span className="tg">{tagNo.slice(0, -4)}<b>{tagNo.slice(-4)}</b></span>;
}

/** One fact of a unit's life in words: "Moved · Emergency shelf · by Ravi". */
export function lifeWords(t: TFunction, lang: string, e: WireAssetEvent): string {
  const outcome: Record<string, string> = { repaired: "stores.assets.repaired", not_repairable: "stores.assets.notRepairable", preventive: "stores.assets.preventive" };
  const note = e.note === null || e.note === "" ? null
    : /^\d{4}-\d{2}-\d{2}$/.test(e.note) ? assetDay(e.note, lang)
    : outcome[e.note] !== undefined ? t(outcome[e.note]!) : e.note;
  return [t(`stores.assets.ev.${e.kind}`, { defaultValue: t("stores.assets.ev.other") }), e.where, note, e.by.name === "" ? null : t("stores.asset.byName", { name: e.by.name })]
    .filter((x): x is string => x !== null && x !== "").join(" · ");
}

/* ═══════════════════════════════ refusals and notices ═══════════════════════════════ */

/** The names a refusal carries ("ask …"), so it is never a dead end (S4a UX, the server's `whoToAsk` names). */
export function askOf(e: unknown): string[] {
  if (!(e instanceof ApiError)) return [];
  const d = (e.body as { detail?: { ask?: unknown } } | null)?.detail;
  return Array.isArray(d?.ask) ? d.ask.filter((x): x is string => typeof x === "string") : [];
}

/** A refusal's few words: the server's code, "No connection" when the network failed, else "Could not save". */
export function useRefusal(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    if (!(e instanceof ApiError)) return t("stores.ticket.offline");
    const code = storesErrorCode(e);
    if (code === "not_permitted" && askOf(e).length > 0) return t("stores.assets.notYourDept", { names: askOf(e).join(", ") });
    if (code === "committee_seat_empty") {
      const seat = (e.body as { detail?: { seat?: unknown } } | null)?.detail?.seat;
      return t(`stores.err.committee_seat_empty_${typeof seat === "string" ? seat : "accounts"}`, { defaultValue: t("stores.err.committee_seat_empty") });
    }
    return code === null ? t("stores.err.failed") : t(`stores.err.${code}`, { defaultValue: t("stores.err.failed") });
  };
}

export type Said = { text: string; ok: boolean } | null;
/** What just happened, in words; pine when done, red when refused. */
export function Notice({ n }: { n: Said }): React.ReactElement | null {
  if (n === null) return null;
  return <p role="status" data-tone={n.ok ? "ok" : "refused"} className={n.ok ? "sa-note" : "sa-note no"}>{n.text}</p>;
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  useEffect(() => {
    const up = (): void => setOnline(true);
    const down = (): void => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return online;
}
export function Offline(): React.ReactElement | null {
  const { t } = useTranslation();
  return useOnline() ? null : <p role="alert" data-testid="stores-offline" className="sa-note no">{t("stores.ticket.offline")}</p>;
}

/* ═══════════════════════════════ scanning ═══════════════════════════════ */

/** The house scan box: the camera (when there is one), and the typed last four under its label; four digits look it up. */
export function ScanBox({ onCode, label }: { onCode: (code: string) => void; label?: string }): React.ReactElement {
  const { t } = useTranslation();
  const [scanning, setScanning] = useState(cameraScanPossible());
  const [noCamera, setNoCamera] = useState(false);
  const [code, setCode] = useState("");
  return (
    <div className="sa-scanbox" data-tour="asset-scan">
      {scanning && <QrScan onRead={(text) => { setScanning(false); onCode(text); }} onClose={(why) => { setScanning(false); if (why === "unavailable") setNoCamera(true); }} />}
      {!scanning && !noCamera && cameraScanPossible() && (
        <button type="button" className="sap-big" onClick={() => setScanning(true)}>{label ?? t("stores.assets.scan")}</button>
      )}
      <label className="sa-field">
        <span>{t("stores.gate.typeLast4")}</span>
        <input
          inputMode="numeric" autoComplete="off" maxLength={4} aria-label={t("stores.gate.typeLast4")} value={code} className="sa-last4"
          onChange={(e) => {
            const c = e.target.value.replace(/\D/g, "").slice(0, 4);
            setCode(c);
            if (c.length === 4) { onCode(c); setCode(""); }
          }}
        />
      </label>
    </div>
  );
}

/** The old scan-or-type (inline styles), kept as it is for the pick and receive screens (`stores-tickets.tsx`). */
export function ScanOrType({ onCode, label }: { onCode: (code: string) => void; label?: string }): React.ReactElement {
  const { t } = useTranslation();
  const [scanning, setScanning] = useState(cameraScanPossible());
  const [noCamera, setNoCamera] = useState(false);
  const [code, setCode] = useState("");
  const btn: React.CSSProperties = { minHeight: 48, padding: "0 12px", borderRadius: 6, border: "1px solid var(--ink, #222)", background: "var(--ink, #222)", color: "var(--paper, #fff)", fontWeight: 600, flexShrink: 0 };
  const input: React.CSSProperties = {
    minHeight: 44, boxSizing: "border-box", width: "100%", fontSize: 20, letterSpacing: 4, padding: "0 10px", borderRadius: 6,
    border: "1px solid var(--ink, #222)", background: "var(--card, #fff)", color: "var(--ink, #222)",
  };
  return (
    <>
      {scanning && <QrScan onRead={(text) => { setScanning(false); onCode(text); }} onClose={(why) => { setScanning(false); if (why === "unavailable") setNoCamera(true); }} />}
      {!scanning && !noCamera && cameraScanPossible() && (
        <button type="button" style={btn} onClick={() => setScanning(true)}>{label ?? t("stores.assets.scan")}</button>
      )}
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span>{t("stores.gate.typeLast4")}</span>
        <input
          inputMode="numeric" autoComplete="off" maxLength={4} aria-label={t("stores.gate.typeLast4")} value={code}
          onChange={(e) => {
            const c = e.target.value.replace(/\D/g, "").slice(0, 4);
            setCode(c);
            if (c.length === 4) { onCode(c); setCode(""); }
          }}
          style={input}
        />
      </label>
    </>
  );
}

/* ═══════════════════════════════ the acts' sheets ═══════════════════════════════ */

export type SheetProps = { unitId: string; onDone: (p: WireAssetLookup) => void; onFail: (e: unknown) => void; onCancel: () => void };

function Sheet({ testId, title, children }: { testId: string; title: string; children: React.ReactNode }): React.ReactElement {
  return <div data-testid={testId} className="sa-sheet"><h3>{title}</h3>{children}</div>;
}
function Cancel({ onCancel }: { onCancel: () => void }): React.ReactElement {
  const { t } = useTranslation();
  return <button type="button" className="sa-btn" onClick={onCancel}>{t("stores.assets.cancel")}</button>;
}

/** The photo's bytes for the JSON body: base64 without the data-URL prefix. */
function blobToBase64(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error ?? new Error("read failed"));
    r.readAsDataURL(b);
  });
}

/** One line of what is wrong; Send. With the passport's button that is two taps (#1114 D19). */
export function FaultSheet({ unitId, onDone, onFail, onCancel }: SheetProps): React.ReactElement {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [withPhoto, setWithPhoto] = useState(false);
  return (
    <Sheet testId="asset-fault-sheet" title={t("stores.assets.reportFault")}>
      <label className="sa-field">
        <span>{t("stores.assets.whatWrong")}</span>
        <input aria-label={t("stores.assets.whatWrong")} maxLength={200} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      </label>
      {withPhoto
        ? <PhotoCapture facing="environment" onCapture={setPhoto} />
        : <button type="button" className="sa-quiet" onClick={() => setWithPhoto(true)}>{t("stores.assets.addPhoto")}</button>}
      <div className="sa-acts">
        <SubmitButton plain className="sa-btn pri" disabled={text.trim() === ""} onClick={async () => {
          try { onDone(await reportAssetFault(unitId, text.trim(), photo === null ? null : await blobToBase64(photo))); } catch (e) { onFail(e); }
        }}>{t("stores.assets.send")}</SubmitButton>
        <Cancel onCancel={onCancel} />
      </div>
    </Sheet>
  );
}

/** "Withdrawn": the HOD or in-charge takes the unit out of use, with one line of why. It stays on the shelf. */
export function WithdrawSheet({ unitId, onDone, onFail, onCancel }: SheetProps): React.ReactElement {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  return (
    <Sheet testId="asset-withdraw-sheet" title={t("stores.assets.withdraw")}>
      <label className="sa-field">
        <span>{t("stores.assets.why")}</span>
        <input aria-label={t("stores.assets.why")} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      </label>
      <div className="sa-acts">
        <SubmitButton plain className="sa-btn pri" disabled={reason.trim() === ""} onClick={async () => {
          try { onDone(await withdrawUnit(unitId, reason.trim())); } catch (e) { onFail(e); }
        }}>{t("stores.assets.withdraw")}</SubmitButton>
        <Cancel onCancel={onCancel} />
      </div>
    </Sheet>
  );
}

/** Decision 18: the regulator's approval or intimation, its kind and number. */
export function PaperSheet({ unitId, onDone, onFail, onCancel }: SheetProps): React.ReactElement {
  const { t } = useTranslation();
  const [kind, setKind] = useState<"decommission" | "transfer" | "intimation">("decommission");
  const [refNo, setRefNo] = useState("");
  return (
    <Sheet testId="asset-paper-sheet" title={t("stores.assets.cond.addPaper")}>
      <div className="sa-two">
        <label className="sa-field">
          <span>{t("stores.assets.cond.paperKind")}</span>
          <select aria-label={t("stores.assets.cond.paperKind")} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            {(["decommission", "transfer", "intimation"] as const).map((k) => <option key={k} value={k}>{t(`stores.assets.cond.paper.${k}`)}</option>)}
          </select>
        </label>
        <label className="sa-field">
          <span>{t("stores.assets.cond.refNo")}</span>
          <input aria-label={t("stores.assets.cond.refNo")} maxLength={80} value={refNo} onChange={(e) => setRefNo(e.target.value)} />
        </label>
      </div>
      <div className="sa-acts">
        <SubmitButton plain className="sa-btn pri" disabled={refNo.trim() === ""} onClick={async () => {
          try { onDone(await addRegulatorPaper(unitId, kind, refNo.trim())); } catch (e) { onFail(e); }
        }}>{t("stores.assets.save")}</SubmitButton>
        <Cancel onCancel={onCancel} />
      </div>
    </Sheet>
  );
}

const REASONS: readonly StoresCondemnationReason[] = ["beyond_repair", "obsolete", "damaged", "lost"];

/** Decision 13: "Ask to scrap" — the HOD or biomedical asks, with a reason from the list (and, for IT, whether it held data). */
export function CondemnSheet({ unitId, onDone, onFail, onCancel }: { unitId: string; onDone: (c: WireCondemnation) => void; onFail: (e: unknown) => void; onCancel: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const [reason, setReason] = useState<StoresCondemnationReason>("beyond_repair");
  const [note, setNote] = useState("");
  const [holdsData, setHoldsData] = useState(false);
  return (
    <Sheet testId="asset-condemn-sheet" title={t("stores.asset.askScrap")}>
      <div className="sa-field">
        <span>{t("stores.assets.cond.reason")}</span>
        <div role="radiogroup" aria-label={t("stores.assets.cond.reason")} className="sa-choice">
          {REASONS.map((r) => (
            <button key={r} type="button" role="radio" aria-checked={reason === r} onClick={() => setReason(r)}>{t(`stores.assets.cond.r.${r}`)}</button>
          ))}
        </div>
      </div>
      <label className="sa-field">
        <span>{t("stores.assets.cond.note")} <span className="opt">{t("stores.asset.optional")}</span></span>
        <input aria-label={t("stores.assets.cond.note")} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <label className="sa-check">
        <input type="checkbox" checked={holdsData} onChange={(e) => setHoldsData(e.target.checked)} />
        <span>{t("stores.assets.cond.holdsData")}</span>
      </label>
      <p className="hint" style={{ margin: 0, fontSize: 12, color: "var(--dim)" }}>{t("stores.asset.scrapHint")}</p>
      <div className="sa-acts">
        <SubmitButton plain className="sa-btn pri" onClick={async () => {
          try { onDone(await proposeCondemnation({ unitId, reason, note: note.trim() || null, holdsData })); } catch (e) { onFail(e); }
        }}>{t("stores.asset.askScrap")}</SubmitButton>
        <Cancel onCancel={onCancel} />
      </div>
    </Sheet>
  );
}

/** Warranty, the service contract, calibration and the day it was installed; labels above, every box optional. */
export function DetailsSheet({ unitId, onDone, onFail, onCancel }: SheetProps): React.ReactElement {
  const { t } = useTranslation();
  const [f, setF] = useState({ warrantyEnd: "", kind: "amc" as "amc" | "cmc", start: "", end: "", calDone: "", calDue: "", agency: "", installedOn: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>): void => setF((x) => ({ ...x, [k]: e.target.value }));
  const date = (k: keyof typeof f, label: string): React.ReactElement => (
    <label className="sa-field"><span>{label}</span><input type="date" aria-label={label} value={f[k]} onChange={set(k)} /></label>
  );
  return (
    <Sheet testId="asset-details-sheet" title={t("stores.assets.addDetails")}>
      <div className="sa-two">{date("warrantyEnd", t("stores.assets.warrantyEnd"))}{date("installedOn", t("stores.assets.installedOn"))}</div>
      <label className="sa-field">
        <span>{t("stores.assets.contract")}</span>
        <select aria-label={t("stores.assets.contract")} value={f.kind} onChange={set("kind")}>
          <option value="amc">{t("stores.assets.amc")}</option>
          <option value="cmc">{t("stores.assets.cmc")}</option>
        </select>
      </label>
      <div className="sa-two">{date("start", t("stores.assets.from"))}{date("end", t("stores.assets.to"))}</div>
      <div className="sa-two">{date("calDone", t("stores.assets.calDone"))}{date("calDue", t("stores.assets.calDue"))}</div>
      <label className="sa-field"><span>{t("stores.assets.agency")}</span><input aria-label={t("stores.assets.agency")} value={f.agency} onChange={set("agency")} /></label>
      <div className="sa-acts">
        <SubmitButton plain className="sa-btn pri" onClick={async () => {
          try {
            onDone(await addAssetDetails(unitId, {
              warrantyEnd: f.warrantyEnd || null,
              contract: f.start !== "" && f.end !== "" ? { kind: f.kind, start: f.start, end: f.end } : null,
              calibration: f.calDone !== "" && f.calDue !== "" && f.agency.trim() !== "" ? { doneOn: f.calDone, dueOn: f.calDue, agency: f.agency.trim() } : null,
              installedOn: f.installedOn || null,
            }));
          } catch (e) { onFail(e); }
        }}>{t("stores.assets.save")}</SubmitButton>
        <Cancel onCancel={onCancel} />
      </div>
    </Sheet>
  );
}

/** "Log a repair": open one (what is wrong) or a preventive visit; under repair, close it as repaired or not repairable. */
export function RepairSheet({ unitId, open, onDone, onFail, onCancel }: SheetProps & { open: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const [note, setNote] = useState("");
  const act = (f: () => Promise<WireAssetLookup>) => async (): Promise<void> => { try { onDone(await f()); } catch (e) { onFail(e); } };
  return (
    <Sheet testId="asset-repair-sheet" title={t("stores.asset.logRepair")}>
      {open ? <p className="sa-explain" style={{ margin: 0, fontSize: 13, color: "var(--dim)" }}>{t("stores.asset.repairOpen")}</p> : (
        <label className="sa-field">
          <span>{t("stores.assets.whatWrong")} <span className="opt">{t("stores.asset.optional")}</span></span>
          <input aria-label={t("stores.assets.whatWrong")} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      )}
      <div className="sa-acts">
        {open ? (
          <>
            <SubmitButton plain className="sa-btn pri" onClick={act(() => closeAssetRepair(unitId, "repaired"))}>{t("stores.assets.repaired")}</SubmitButton>
            <SubmitButton plain className="sa-btn" onClick={act(() => closeAssetRepair(unitId, "not_repairable"))}>{t("stores.assets.notRepairable")}</SubmitButton>
          </>
        ) : (
          <>
            <SubmitButton plain className="sa-btn pri" onClick={act(() => openAssetRepair(unitId, note.trim() || null))}>{t("stores.assets.openRepair")}</SubmitButton>
            <SubmitButton plain className="sa-btn" onClick={act(() => closeAssetRepair(unitId, "preventive"))}>{t("stores.assets.preventive")}</SubmitButton>
          </>
        )}
        <Cancel onCancel={onCancel} />
      </div>
    </Sheet>
  );
}

/** Any department's shelf (the masters' list when this person may read it, else their own shelves). */
export function useShelves(): WireStoresShelf[] {
  const all = useQuery({ queryKey: ["stores", "all-shelves"], queryFn: listAllShelves, retry: false });
  const mine = useQuery({ queryKey: ["stores", "my-shelves"], queryFn: myShelves, retry: false });
  return all.data?.shelves ?? mine.data?.shelves ?? [];
}

/** Decision 17: "Move to another place" asks the receiving department, who accepts it on their phone. */
export function TransferSheet({ unitId, from, onDone, onFail, onCancel }: SheetProps & { from: string }): React.ReactElement {
  const { t } = useTranslation();
  const shelves = useShelves().filter((s) => s.id !== from);
  const [to, setTo] = useState("");
  return (
    <Sheet testId="asset-transfer-sheet" title={t("stores.asset.move")}>
      <label className="sa-field">
        <span>{t("stores.assets.toWhich")}</span>
        <select aria-label={t("stores.assets.toWhich")} value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">{t("stores.asset.pickShelf")}</option>
          {shelves.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <span className="hint">{t("stores.asset.moveHint")}</span>
      </label>
      <div className="sa-acts">
        <SubmitButton plain className="sa-btn pri" disabled={to === ""} onClick={async () => {
          try { onDone(await proposeAssetTransfer(unitId, to)); } catch (e) { onFail(e); }
        }}>{t("stores.asset.moveGo")}</SubmitButton>
        <Cancel onCancel={onCancel} />
      </div>
    </Sheet>
  );
}

/* ═══════════════════════════════ after the committee: sell, hand over, write off ═══════════════════════════════ */

const rupeesToPaise = (v: string): number => Math.round(Number(v.replace(/[^\d.]/g, "") || "0") * 100);

/**
 * Decision 14: one buyer up to ₹25,000; above it three written bids, the highest wins (the buyer is the highest
 * bidder); an e-waste recycler gives its certificate; a buy-back names the new unit's purchase order. A unit that held
 * data needs the wipe certificate first; a regulated unit its regulator's paper (both refused by the server, in words).
 */
export function DisposeForm({ c, onDone, onFail }: { c: WireCondemnation; onDone: () => void; onFail: (e: unknown) => void }): React.ReactElement {
  const { t } = useTranslation();
  const buyers = useQuery({ queryKey: ["stores", "assets", "buyers"], queryFn: disposalBuyers, retry: false });
  const [f, setF] = useState({ method: "scrap_sale" as DisposeBody["method"], buyerId: "", amount: "", invoiceNo: "", receiptRef: "", poRef: "", certificateNo: "", wipe: "" });
  const [bids, setBids] = useState([{ vendorId: "", amount: "" }, { vendorId: "", amount: "" }, { vendorId: "", amount: "" }]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>): void => setF((x) => ({ ...x, [k]: e.target.value }));
  const amountPaise = rupeesToPaise(f.amount);
  const needBids = f.method === "scrap_sale" && amountPaise > 2_500_000;
  const vendors = buyers.data ?? [];
  const field = (k: keyof typeof f, label: string, mode?: "decimal"): React.ReactElement => (
    <label className="sa-field"><span>{label}</span><input aria-label={label} inputMode={mode} value={f[k]} onChange={set(k)} /></label>
  );
  return (
    <Sheet testId="asset-dispose" title={t("stores.asset.disposeTitle")}>
      <div role="radiogroup" aria-label={t("stores.assets.cond.method")} className="sa-choice">
        {(["scrap_sale", "buy_back", "e_waste"] as const).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={f.method === m} onClick={() => setF((x) => ({ ...x, method: m }))}>{t(`stores.assets.cond.m.${m}`)}</button>
        ))}
      </div>
      <div className="sa-two">
        <label className="sa-field">
          <span>{t(f.method === "e_waste" ? "stores.assets.cond.recycler" : "stores.assets.cond.buyer")}</span>
          <select aria-label={t("stores.assets.cond.buyer")} value={f.buyerId} onChange={set("buyerId")}>
            <option value="" />
            {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </label>
        {field("amount", t("stores.assets.cond.amount"), "decimal")}
        {field("invoiceNo", t("stores.assets.cond.invoice"))}
        {f.method === "scrap_sale" && field("receiptRef", t("stores.assets.cond.receipt"))}
        {f.method === "buy_back" && field("poRef", t("stores.assets.cond.po"))}
        {f.method === "e_waste" && field("certificateNo", t("stores.assets.cond.certificate"))}
        {c.holdsData && field("wipe", t("stores.assets.cond.wipe"))}
      </div>
      {needBids && (
        <div className="sa-field">
          <span>{t("stores.assets.cond.bids")}</span>
          {bids.map((b, i) => (
            <div key={i} className="sa-two">
              <select aria-label={`${t("stores.assets.cond.bid")} ${String(i + 1)}`} value={b.vendorId}
                onChange={(e) => setBids((x) => x.map((y, j) => (j === i ? { ...y, vendorId: e.target.value } : y)))}>
                <option value="">{t("stores.assets.cond.bidder")}</option>
                {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
              <input aria-label={`${t("stores.assets.cond.amount")} ${String(i + 1)}`} inputMode="decimal" value={b.amount} placeholder={t("stores.assets.cond.amount")}
                onChange={(e) => setBids((x) => x.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} />
            </div>
          ))}
        </div>
      )}
      <p style={{ margin: 0, fontSize: 12, color: "var(--dim)" }}>{t("stores.assets.cond.taxNote")}</p>
      <div className="sa-acts">
        <SubmitButton plain className="sa-btn pri" disabled={f.buyerId === "" || f.invoiceNo.trim() === ""} onClick={async () => {
          const body: DisposeBody = {
            method: f.method, buyerId: f.buyerId, amountPaise, invoiceNo: f.invoiceNo.trim(),
            receiptRef: f.receiptRef.trim() || null, poRef: f.poRef.trim() || null, certificateNo: f.certificateNo.trim() || null, wipeCertificateNo: f.wipe.trim() || null,
            ...(needBids ? { bids: bids.filter((b) => b.vendorId !== "").map((b) => ({ vendorId: b.vendorId, amountPaise: rupeesToPaise(b.amount) })) } : {}),
          };
          try { await disposeCondemned(c.id, body); onDone(); } catch (e) { onFail(e); }
        }}>{t("stores.assets.cond.disposeGo")}</SubmitButton>
      </div>
    </Sheet>
  );
}

/** An approved loss: the inquiry note's number, then the write-off. */
export function LossForm({ c, onDone, onFail }: { c: WireCondemnation; onDone: () => void; onFail: (e: unknown) => void }): React.ReactElement {
  const { t } = useTranslation();
  const [no, setNo] = useState("");
  return (
    <Sheet testId="asset-loss" title={t("stores.assets.cond.writeOff")}>
      <label className="sa-field">
        <span>{t("stores.assets.cond.inquiry")}</span>
        <input aria-label={t("stores.assets.cond.inquiry")} value={no} onChange={(e) => setNo(e.target.value)} />
      </label>
      <div className="sa-acts">
        <SubmitButton plain className="sa-btn pri" disabled={no.trim() === ""} onClick={async () => {
          try { await writeOffLoss(c.id, no.trim()); onDone(); } catch (e) { onFail(e); }
        }}>{t("stores.assets.cond.writeOff")}</SubmitButton>
      </div>
    </Sheet>
  );
}

/** A proposal's signatures so far, "2 of 4 signed". */
export function signedOf(c: WireCondemnation): { n: number; of: number } {
  return { n: c.seats.filter((x) => x.signed?.kind === "sign").length, of: c.seats.length };
}
/** A proposal's word, toned: pending gold, objected red, approved gold (it waits on the store), done grey. */
export function CondPill({ status }: { status: StoresCondemnationStatus }): React.ReactElement {
  const { t } = useTranslation();
  const tone: Tone = status === "pending" || status === "approved" ? "gd" : status === "objected" ? "rd" : "";
  return <span className={`sa-pill ${tone}`} data-cond={status}>{t(`stores.assets.cond.status.${status}`)}</span>;
}
