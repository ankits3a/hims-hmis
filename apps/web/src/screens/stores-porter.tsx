import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import { QrScan, cameraScanPossible } from "../components/qr-scan";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresFind, StoresHelp } from "../components/stores/stores-guide";
import { custodyLookup, handOverCustody, myCustody, returnUndelivered, storesErrorCode, takeCustody } from "../lib/stores-api";
import { porterDoneToday } from "../lib/stores-floor-api";
import { requestLabel } from "../lib/stores-request";
import { hhmm, useAge } from "./stores-courier";
import { last4 } from "./stores-floor-model";
import type { WireCustodyLookup, WirePorterRow, WireTicket } from "@hmis/contracts";
import "../styles/paper-pine.css";
import "./desk-one/desk-one.css";
import "./stores-work.css";
import "./stores-floor.css";

/**
 * #1154 (phase 2, slice R7) — IN MY HANDS, the porter's phone (the Shelf.dc.html pattern): one column, what I carry
 * (the destination first, the request, from where, how many items, minutes since I took it), "Scan to take" (the camera
 * reads the slip's QR; the server names whose hands it is in — the store, or another porter — and one tap takes it),
 * the typed fallback labelled for what it is ("Last 4 digits of request no."), "Hand over" (this bag's code on my screen
 * for the next porter to scan; the ward receives on its own phone), "Bring back" (asks first), and Done today.
 *
 * Every act is the S2b intent it was: `custody/take` or `custody/hand-over` (the server's lookup says which, and names
 * the holder, so the porter never types a person), `tickets/:id/return-undelivered`. Done today is the floor's read.
 */
const PORTER_WORDS: Record<string, string> = {
  unknown_ticket: "stores.ticket.noSuchTicket", ambiguous_code: "stores.ticket.twoMatch", already_yours: "stores.ticket.alreadyYours",
  not_in_your_hands: "stores.ticket.notInHands", not_permitted: "stores.ticket.portersOnly", not_in_transit: "stores.ticket.notOnItsWay",
};

/** What a request carries, in one line: "Wet mop refill 20, Household gloves 12". */
const itemsOf = (tk: WireTicket): string =>
  tk.lines.filter((l) => (l.qtyIssued ?? l.qtyApproved ?? l.qtyBase) > 0).map((l) => `${l.itemName} ${String(l.qtyIssued ?? l.qtyApproved ?? l.qtyBase)}`).join(", ");

/** True while the browser says it is online; the screen says "No connection" otherwise. */
function useOnline(): boolean {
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

export const StoresPorter = withStoresDock(function StoresPorter(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const online = useOnline();
  const q = useQuery({ queryKey: ["stores", "custody-mine"], queryFn: myCustody, retry: false });
  const done = useQuery({ queryKey: ["stores", "custody-done"], queryFn: porterDoneToday, retry: false });
  const [code, setCode] = useState("");
  const [scanning, setScanning] = useState(false);
  const [noCamera, setNoCamera] = useState(false);
  const [found, setFound] = useState<{ code: string; at: WireCustodyLookup } | null>(null);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = (): Promise<unknown> => Promise.all([
    qc.invalidateQueries({ queryKey: ["stores", "custody-mine"] }), qc.invalidateQueries({ queryKey: ["stores", "custody-done"] }),
  ]);
  const refuse = (e: unknown): void => {
    const c = storesErrorCode(e);
    setNotice({ text: t(c !== null && PORTER_WORDS[c] !== undefined ? PORTER_WORDS[c] : "stores.shelf.failed"), ok: false });
    setFound(null);
    setCode("");
  };
  const find = (c: string): void => {
    setNotice(null);
    setBusy(true);
    custodyLookup(c).then((at) => setFound({ code: c, at })).catch(refuse).finally(() => setBusy(false));
  };
  const take = (): void => {
    if (found === null) return;
    setBusy(true);
    (found.at.act === "take" ? takeCustody(found.code) : handOverCustody(found.code, found.at.holder.id))
      .then(() => { setNotice({ text: t("stores.ticket.taken"), ok: true }); setFound(null); setCode(""); return refresh(); })
      .catch(refuse)
      .finally(() => setBusy(false));
  };
  const rows: WirePorterRow[] = q.data?.rows ?? [];
  const doneRows = done.data?.rows ?? [];
  // After a camera that did not open, the button stays: a second tap tries again (a permission tapped away, a busy camera).
  const canScan = cameraScanPossible();

  return (
    <div className="pp sw flr" data-lang={i18n.language.startsWith("hi") ? "hi" : "en"} data-testid="stores-porter">
      <div className="flr-col">
        <div className="flr-head">
          <div className="t">
            <h1>{t("stores.ticket.porterTitle")}</h1>
            {q.data !== undefined && <span className="sub">{t("stores.floor.porter.sub", { n: rows.length, m: doneRows.length })}</span>}
          </div>
          <StoresHelp screen="porter" />
        </div>
        <StoresFind />
        {!online && <p role="alert" data-testid="stores-offline" className="flr-note no">{t("stores.ticket.offline")}</p>}
        {notice !== null && <p role="status" className={`flr-note ${notice.ok ? "ok" : "no"}`}>{notice.text}</p>}

        {found !== null ? (
          <section className="flr-card act" data-testid="porter-confirm">
            <span className="flr-tag">{t(found.at.act === "take" ? "stores.floor.porter.atStore" : "stores.floor.porter.fromPorter")}</span>
            <strong style={{ fontSize: 17 }}>{t("stores.ticket.takingFrom", { name: found.at.holder.name })}</strong>
            <span className="big" style={{ fontSize: 18 }}>{`→ ${found.at.ticket.shelf.name}`}</span>
            <span className="dim">{`${requestLabel(found.at.ticket.indentNo, i18n.language)} · ${t("stores.ux.from", { name: found.at.ticket.source.name })}`}</span>
            <span className="dim">{itemsOf(found.at.ticket)}</span>
            <div className="flr-acts">
              <button type="button" className="flr-btn pri" style={{ flex: 1 }} disabled={busy} onClick={take}>{t("stores.ticket.take")}</button>
              <button type="button" className="flr-btn" onClick={() => { setFound(null); setCode(""); }}>{t("stores.ticket.cancel")}</button>
            </div>
          </section>
        ) : scanning ? (
          <QrScan
            onRead={(text) => { setScanning(false); find(text); }}
            onClose={(why) => { setScanning(false); if (why === "unavailable") setNoCamera(true); }}
          />
        ) : (
          <>
            {canScan && (
              <button type="button" className="flr-big" data-tour="porter-scan" disabled={busy} onClick={() => { setNotice(null); setScanning(true); }}>
                {t("stores.floor.porter.scanTake")}
              </button>
            )}
            <div className="flr-type" data-tour="porter-type">
              <label className="lbl" htmlFor="flr-code">{t("stores.ticket.typeLast4")}</label>
              <input
                id="flr-code" className="flr-digits" inputMode="numeric" autoComplete="off" maxLength={4} aria-label={t("stores.ticket.typeLast4")}
                aria-describedby="flr-code-hint" value={code} disabled={busy}
                onChange={(e) => {
                  const c = e.target.value.replace(/\D/g, "").slice(0, 4);
                  setCode(c);
                  if (c.length === 4) find(c);
                }}
              />
              <span className="hint" id="flr-code-hint">{t("stores.floor.porter.typeHint")}</span>
              {noCamera && <span className="nocam" data-testid="porter-no-camera">{t("stores.floor.porter.noCamera")}</span>}
            </div>
          </>
        )}

        <span className="flr-tag">{`${t("stores.floor.porter.carrying")} · ${String(rows.length)}`}</span>
        <div className="flr-list" data-tour="porter-list">
          {q.data === undefined && !q.isError ? (
            <div className="flr-row" aria-busy="true"><span className="dim">{t("stores.requests.loading")}</span></div>
          ) : q.isError ? (
            <div className="flr-row" role="alert"><span className="dim">{t(storesErrorCode(q.error) === "not_permitted" ? "stores.ticket.portersOnly" : "stores.err.loadFailed")}</span></div>
          ) : rows.length === 0 ? (
            <StoresEmpty text={t("stores.ticket.nothingInHands")} hint={t("stores.ticket.emptyPorterHint")} />
          ) : rows.map((r) => <CarryRow key={r.ticket.id} row={r} onDone={refresh} />)}
        </div>

        {done.data !== undefined && (
          <>
            <span className="flr-tag">{`${t("stores.floor.porter.doneTag")} · ${String(doneRows.length)}`}</span>
            <div className="flr-list" data-testid="porter-done">
              {doneRows.length === 0 ? (
                <div className="flr-row done"><span className="dim">{t("stores.floor.porter.noneDone")}</span></div>
              ) : doneRows.map((d) => (
                <div key={`${d.ticket.id}-${d.at}`} className="flr-row done" data-testid={`porter-done-${d.ticket.id}`}>
                  <div className="main">
                    <span className="to">{`→ ${d.to.name}`}</span>
                    <span className="meta">
                      <Link to="/stores/tickets/$indentId" params={{ indentId: d.ticket.id }} className="stores-no">{requestLabel(d.ticket.indentNo, i18n.language)}</Link>
                      {` · ${t(`stores.floor.porter.how.${d.how}`, { name: d.by?.name ?? "" })} · ${hhmm(d.at)}`}
                    </span>
                  </div>
                  <span className="mins">{t("stores.requests.ageMin", { n: d.minutes })}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
});

/** One bag in my hands: where it goes first, then the request, from where, what, and my two acts on it. */
function CarryRow({ row, onDone }: { row: WirePorterRow; onDone: () => Promise<unknown> }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const age = useAge();
  const [open, setOpen] = useState<"none" | "hand" | "back">("none");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const tk = row.ticket;
  return (
    <div className="flr-row" data-testid={`porter-${tk.id}`}>
      <div className="main">
        <span className="to" data-testid="porter-to">{`→ ${row.to.name}`}</span>
        <span className="meta">
          <Link to="/stores/tickets/$indentId" params={{ indentId: tk.id }} className="stores-no">{requestLabel(tk.indentNo, i18n.language)}</Link>
          {` · ${t("stores.ux.from", { name: row.from.name })} · ${t("stores.floor.porter.items", { count: tk.lines.length })}`}
        </span>
        <span className="meta">{itemsOf(tk)}</span>
        {open === "hand" && (
          <div className="pk-qr" data-testid={`porter-handover-${tk.id}`}>
            <QRCodeSVG value={tk.indentNo} size={132} />
            <div className="txt">
              <strong>{t("stores.floor.porter.handOverTitle")}</strong>
              <span className="digits">{last4(tk.indentNo)}</span>
              <span className="how">{t("stores.floor.porter.handOverHow", { digits: last4(tk.indentNo) })}</span>
            </div>
          </div>
        )}
        {open === "back" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
            <strong>{t("stores.ux.bringBackTo", { name: row.from.name })}</strong>
            <div className="flr-acts">
              <button type="button" className="flr-btn pri" disabled={busy} onClick={() => {
                setBusy(true);
                returnUndelivered(tk.id).then(() => { setOpen("none"); return onDone(); })
                  .catch((e: unknown) => { const c = storesErrorCode(e); setNotice(t(c !== null && PORTER_WORDS[c] !== undefined ? PORTER_WORDS[c] : "stores.shelf.failed")); })
                  .finally(() => setBusy(false));
              }}>{t("stores.ux.yesBringBack")}</button>
              <button type="button" className="flr-btn" onClick={() => setOpen("none")}>{t("stores.ticket.cancel")}</button>
            </div>
          </div>
        ) : (
          <div className="flr-acts">
            <button type="button" className="flr-btn" aria-expanded={open === "hand"} onClick={() => setOpen((o) => (o === "hand" ? "none" : "hand"))}>{t("stores.floor.porter.handOver")}</button>
            <button type="button" className="flr-btn" onClick={() => setOpen("back")}>{t("stores.ticket.returnBack")}</button>
          </div>
        )}
        {notice !== null && <span className="nocam" role="status">{notice}</span>}
      </div>
      <span className={`mins${row.minutes >= 30 ? " late" : ""}`}>{age(row.minutes)}</span>
    </div>
  );
}
