import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { QrScan, cameraScanPossible } from "../components/qr-scan";
import { printDocumentHere, readPrintSetting } from "../lib/browser-print";
import {
  closeGatePass, gatePassForm, gatePassLookup, gatePassPrint, listGatePasses, raiseGatePass, scanGatePass, searchItems, storesErrorCode,
} from "../lib/stores-api";
import { useOnline } from "./stores-tickets";
import { PASS_CHIPS, PASS_PILL, PASS_PROBLEM_CHIPS, inPassChip, istToday, last4, matchesPass, sortPasses } from "./stores-floor-model";
import type { PassChip } from "./stores-floor-model";
import type { GatePassRaise } from "../lib/stores-api";
import type { WireGatePass, WireGatePassLookup, WireGatePassSource } from "@hmis/contracts";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresFind, StoresHelp } from "../components/stores/stores-guide";
import "../styles/paper-pine.css";
import "./desk-one/desk-one.css";
import "./stores-work.css";
import "./stores-floor.css";

/**
 * STORES S2c (#1119) — THE GATE (the guard, phone) AND GATE PASSES (the store); #1154 (phase 2, slice R7) — both in the
 * house pattern.
 *
 * Gate (phone-first, the Shelf.dc.html pattern): it opens on the camera (#1119 D6); "Scan pass" opens it again; the
 * typed number sits in a card of its own, labelled with what to type. The pass card names the pass, Returnable or not,
 * to whom, from where, who raised it, when it is due back, the items, and ONE primary — "Let out" or "Let in" (a
 * partial return lowers a line first). A camera that does not open is a red line in the typed card, never an alarm.
 *
 * Gate passes (desktop list + drawer, the Users pattern): search first, chips with live counts (All · Out now · Due back
 * today · Overdue · Returned · Non-returnable), one row per pass under column heads, a drawer per pass (its items, its
 * scans at the gate, Print pass, Close pass before it leaves), and "+ New pass" as a drawer with labels above the boxes.
 *
 * Every act is the S2c intent it was (`gate-passes/scan`, `gate-passes`, `gate-passes/:id/close`); the server asks the
 * grants (`stores.gatepass.scan` / `.raise`) and refuses the raiser as scanner.
 */
const STATUS_KEY: Record<WireGatePass["status"], string> = {
  raised: "stores.gate.status.raised", out: "stores.gate.status.out", overdue: "stores.gate.status.overdue",
  back: "stores.gate.status.back", closed: "stores.gate.status.closed",
};
const REFUSAL_KEY: Record<string, string> = {
  pass_not_valid: "stores.gate.notValid", not_out: "stores.gate.notValid", already_out: "stores.gate.alreadyOut", own_pass: "stores.gate.ownPass",
  ambiguous_code: "stores.gate.twoMatch", not_permitted: "stores.gate.notYourRole", more_than_out: "stores.gate.moreThanOut",
  ref_required: "stores.gate.refNeeded", party_required: "stores.gate.partyNeeded", due_back_required: "stores.gate.dueNeeded",
  more_than_on_hand: "stores.shelf.moreThanOnHand", already_on_pass: "stores.gate.alreadyOnPass", pass_closed: "stores.gate.status.closed",
  reason_required: "stores.gate.reasonNeeded", bad_quantity: "stores.ticket.onlyDown",
};

function useRefusal(): (e: unknown) => string {
  const { t } = useTranslation();
  return (e) => {
    const code = storesErrorCode(e);
    return t(code !== null && REFUSAL_KEY[code] !== undefined ? REFUSAL_KEY[code] : "stores.shelf.failed");
  };
}

const dayLabel = (d: string, lang: string): string =>
  new Date(`${d}T00:00:00+05:30`).toLocaleDateString(lang === "hi" ? "hi-IN" : "en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const whenLabel = (iso: string, lang: string): string =>
  new Date(iso).toLocaleString(lang === "hi" ? "hi-IN" : "en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

/** "Electric drill 2 · Bulb 4" — the pass's items in one line. */
const itemsLine = (p: WireGatePass): string => p.lines.map((l) => `${l.itemName} ${String(l.qty)}`).join(" · ");

// ═══════════════════════════════ Gate (the guard) ═══════════════════════════════

export const StoresGate = withStoresDock(function StoresGate(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const refusal = useRefusal();
  const online = useOnline();
  // #1119 D6: the Gate opens on the scanner, with no tap.
  const [scanning, setScanning] = useState(cameraScanPossible());
  const [noCamera, setNoCamera] = useState(false);
  const [code, setCode] = useState("");
  const [found, setFound] = useState<WireGatePassLookup | null>(null);
  const [back, setBack] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const lang = i18n.language.startsWith("hi") ? "hi" : "en";

  const reset = (msg: { text: string; ok: boolean } | null): void => {
    setFound(null);
    setCode("");
    setBack({});
    setNotice(msg);
    setScanning(!noCamera && cameraScanPossible());
  };
  const find = (c: string): void => {
    setNotice(null);
    setScanning(false);
    setBusy(true);
    gatePassLookup(c).then((r) => { setFound(r); setBack({}); }).catch((e: unknown) => reset({ text: refusal(e), ok: false })).finally(() => setBusy(false));
  };
  const act = (): void => {
    if (found === null) return;
    const lines = found.act === "entry"
      ? found.pass.lines.filter((l) => l.out > 0).map((l) => ({ itemId: l.itemId, qty: Number(back[l.itemId] ?? String(l.out)) })).filter((l) => l.qty > 0)
      : undefined;
    if (lines !== undefined && lines.length === 0) { setNotice({ text: t("stores.gate.nothingIn"), ok: false }); return; }
    setBusy(true);
    scanGatePass(found.pass.passNo, found.act, lines)
      .then(() => reset({ text: t("stores.gate.recorded"), ok: true }))
      .catch((e: unknown) => reset({ text: refusal(e), ok: false }))
      .finally(() => setBusy(false));
  };
  const p = found?.pass ?? null;
  const overdue = p !== null && p.status === "overdue";

  return (
    // #1119 D6 pins the root's own style: nothing on this screen scrolls sideways at 390 px.
    <div className="pp sw flr" data-lang={lang} data-testid="stores-gate" style={{ overflowX: "hidden", maxWidth: "100%" }}>
      <div className="flr-col">
        <div className="flr-head" data-tour="gate-title">
          <div className="t">
            <h1>{t("stores.gate.title")}</h1>
            <span className="sub">{t("stores.floor.gate.sub")}</span>
          </div>
          <StoresHelp screen="gate" />
        </div>
        <StoresFind />
        {!online && <p role="alert" data-testid="stores-offline" className="flr-note no">{t("stores.ticket.offline")}</p>}
        {notice !== null && <p role="status" data-tone={notice.ok ? "ok" : "refused"} className={`flr-note ${notice.ok ? "ok" : "no"}`}>{notice.text}</p>}

        {p !== null && found !== null ? (
          <section data-testid="gate-pass" className={`flr-card ${overdue ? "stop" : "act"}`}>
            <div className="row">
              <span className="big">{p.passNo}</span>
              <span className={`sw-pill ${PASS_PILL[p.status]}`}>{t(STATUS_KEY[p.status])}</span>
            </div>
            <div className="row">
              <span className={`sw-pill ${p.kind === "returnable" ? "gd" : ""}`}>{t(p.kind === "returnable" ? "stores.gate.returnable" : "stores.gate.nonReturnable")}</span>
              {p.purpose !== null && <span className="dim">{t(`stores.gate.purposes.${p.purpose}`)}</span>}
            </div>
            <div className="kv">
              <span>{t("stores.floor.gate.to")}</span><span>{p.party}</span>
              <span>{t("stores.floor.gate.from")}</span><span>{p.store.name}</span>
              <span>{t("stores.floor.gate.raisedBy")}</span><span>{p.raisedBy.name}</span>
              {p.dueBack !== null && <><span>{t("stores.gate.dueBackLabel")}</span>
                <span style={overdue ? { color: "var(--red)", fontWeight: 600 } : undefined}>{dayLabel(p.dueBack, lang)}</span></>}
            </div>
            <span className="flr-tag">{t(found.act === "entry" ? "stores.gate.comingIn" : "stores.floor.gate.itemsTag")}</span>
            <div className="flr-lines">
              {p.lines.map((l) => (
                <div key={l.itemId} data-testid={`gate-line-${l.itemId}`} className="flr-line" style={{ whiteSpace: "nowrap", overflow: "hidden" }}>
                  <span className="nm" style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}>{l.itemName}</span>
                  {found.act === "entry" && l.out > 0 ? (
                    <input
                      className="flr-qty" type="number" inputMode="numeric" min={0} max={l.out} aria-label={`${t("stores.gate.comingIn")} · ${l.itemName}`}
                      value={back[l.itemId] ?? String(l.out)}
                      onChange={(e) => setBack((b) => ({ ...b, [l.itemId]: String(Math.max(0, Math.min(l.out, Number(e.target.value.replace(/\D/g, "") || "0")))) }))}
                    />
                  ) : (
                    <span className="q">{String(found.act === "entry" ? l.out : l.qty)}</span>
                  )}
                  <span className="u">{l.baseUom}</span>
                </div>
              ))}
            </div>
            <button type="button" className="flr-big" disabled={busy} onClick={act}>{t(found.act === "exit" ? "stores.gate.letOut" : "stores.gate.letIn")}</button>
            <button type="button" className="flr-btn" disabled={busy} onClick={() => reset(null)}>{t("stores.ticket.cancel")}</button>
          </section>
        ) : busy ? (
          <div className="flr-card" aria-busy="true"><span className="dim">{t("stores.requests.loading")}</span></div>
        ) : (
          <>
            {scanning ? (
              <QrScan
                onRead={(text) => find(text)}
                onClose={(why) => { setScanning(false); if (why === "unavailable") setNoCamera(true); }}
              />
            ) : cameraScanPossible() ? (
              // After a camera that did not open, the same button tries again (a permission tapped away, a busy camera).
              <button type="button" className="flr-big" data-tour="gate-scan" onClick={() => { setNotice(null); setScanning(true); }}>{t("stores.gate.scan")}</button>
            ) : null}
            <div className="flr-type" data-tour="gate-type">
              <label className="lbl" htmlFor="gate-code">{t("stores.gate.typeLast4")}</label>
              <input
                id="gate-code" className="flr-digits" inputMode="numeric" autoComplete="off" maxLength={4} aria-describedby="gate-code-hint" value={code}
                onChange={(e) => {
                  const c = e.target.value.replace(/\D/g, "").slice(0, 4);
                  setCode(c);
                  if (c.length === 4) find(c);
                }}
              />
              <span className="hint" id="gate-code-hint">{t("stores.floor.gate.typeHint")}</span>
              {noCamera && <span className="nocam" data-testid="gate-no-camera">{t("stores.floor.gate.noCamera")}</span>}
            </div>
          </>
        )}
      </div>
    </div>
  );
});

// ═══════════════════════════════ Gate passes (the store) ═══════════════════════════════

function printPass(passId: string): Promise<void> {
  if (readPrintSetting().mode === "relay") return Promise.resolve();
  return gatePassPrint(passId).then((doc) => { if (doc !== null) void printDocumentHere(doc); });
}

export const StoresPasses = withStoresDock(function StoresPasses(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("hi") ? "hi" : "en";
  const q = useQuery({ queryKey: ["stores", "gate-passes"], queryFn: listGatePasses, retry: false });
  // #1154 (D5): an F8 hit opens one pass (`?pass=<id>`).
  const linked = (useSearch({ strict: false }) as { pass?: string }).pass;
  const [open, setOpen] = useState<string | null>(linked ?? null);
  const [making, setMaking] = useState(false);
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<PassChip>("all");
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => { if (linked !== undefined) { setOpen(linked); setMaking(false); } }, [linked]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const typing = e.target instanceof HTMLElement && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT");
      if (e.key === "/" && !typing) { e.preventDefault(); search.current?.focus(); }
      if (e.key === "Escape") { if (making) setMaking(false); else if (open !== null) setOpen(null); else setQuery(""); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, making]);

  const today = istToday();
  const all = useMemo(() => sortPasses(q.data?.passes ?? []), [q.data]);
  const found = all.filter((p) => matchesPass(p, query));
  const shown = found.filter((p) => inPassChip(p, chip, today));
  const openPass = all.find((p) => p.id === open) ?? null;
  const startNew = (): void => { setOpen(null); setMaking(true); };

  return (
    <div className="pp sw flrw" data-lang={lang} data-testid="stores-passes">
      <div className="sw-body">
        <main className="sw-main">
          <div className="sw-head">
            <h1>{t("stores.gate.passesTitle")}</h1>
            <span className="sub">{t("stores.floor.passes.sub")}</span>
            <span className="grow" />
            <StoresHelp screen="passes" />
            <button type="button" className="sw-btn pri" data-testid="new-pass" onClick={startNew}>
              <span aria-hidden="true">+</span>{t("stores.gate.newPass")}
            </button>
          </div>
          <label className="sw-search">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5c6f66" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <input ref={search} className="in" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("stores.floor.passes.search")}
              aria-label={t("stores.floor.passes.search")} data-testid="passes-search" />
            <span className="kb" aria-hidden="true">/</span>
          </label>
          <div className="sw-chips" role="group" aria-label={t("stores.floor.pick.chipsLabel")}>
            {PASS_CHIPS.map((c) => {
              const n = found.filter((p) => inPassChip(p, c, today)).length;
              return (
                <button key={c} type="button" data-testid={`pass-chip-${c}`} aria-pressed={chip === c}
                  className={`sw-chip${PASS_PROBLEM_CHIPS.includes(c) && n > 0 && chip !== c ? " warn" : ""}`} onClick={() => setChip(c)}>
                  {t(`stores.floor.passes.chip.${c}`)}<b>{n}</b>
                </button>
              );
            })}
          </div>
          <section className="sw-list" aria-label={t("stores.gate.passesTitle")} data-tour="passes-list">
            {q.isError ? (
              <div className="sw-empty" role="alert">{t(storesErrorCode(q.error) === "not_permitted" ? "stores.gate.notYourRole" : "stores.err.loadFailed")}</div>
            ) : q.data === undefined ? (
              <div className="sw-empty">{t("stores.requests.loading")}</div>
            ) : all.length === 0 ? (
              <StoresEmpty text={t("stores.gate.empty")} hint={t("stores.gate.emptyHint")}
                action={<button type="button" className="gd-empty-act" onClick={startNew}>{t("stores.gate.newPass")}</button>} />
            ) : (
              <>
                <div className="gp-head" aria-hidden="true">
                  <span>{t("stores.floor.passes.col.pass")}</span><span>{t("stores.floor.passes.col.to")}</span><span>{t("stores.floor.passes.col.items")}</span>
                  <span>{t("stores.floor.passes.col.due")}</span><span>{t("stores.floor.passes.col.state")}</span>
                </div>
                {shown.length === 0 ? (
                  <StoresEmpty text={t("stores.floor.passes.noMatch")}
                    action={<button type="button" className="gd-empty-act" onClick={() => { setQuery(""); setChip("all"); }}>{t("stores.today.showAll")}</button>} />
                ) : shown.map((p) => {
                  const due = p.dueBack === null ? "" : p.status === "overdue" ? "late" : p.dueBack === today && p.status === "out" ? "today" : "";
                  return (
                    <button key={p.id} type="button" className="sw-row gp-row" data-testid={`pass-${p.id}`} aria-current={open === p.id} onClick={() => { setMaking(false); setOpen(p.id); }}>
                      <span className="gp-no"><span className="n">{last4(p.passNo)}</span><span className="k">{p.passNo}</span></span>
                      <span className="gp-cell gp-who"><span>{p.party}</span>
                        <span className="s">{`${t(p.kind === "returnable" ? "stores.gate.returnable" : "stores.gate.nonReturnable")}${p.purpose === null ? "" : ` · ${t(`stores.gate.purposes.${p.purpose}`)}`}`}</span></span>
                      <span className="gp-cell gp-what"><span>{itemsLine(p)}</span><span className="s">{t("stores.ux.from", { name: p.store.name })}</span></span>
                      <span className={`gp-due ${due}`}>{p.dueBack === null ? "—" : dayLabel(p.dueBack, lang)}</span>
                      <span className={`sw-pill ${PASS_PILL[p.status]}`}>{t(STATUS_KEY[p.status])}</span>
                    </button>
                  );
                })}
                <div className="sw-foot">{t("stores.floor.pick.shown", { n: shown.length, total: all.length })}</div>
              </>
            )}
          </section>
        </main>
        {making ? (
          <NewPass onClose={() => setMaking(false)} onMade={(id) => { setMaking(false); setOpen(id); }} />
        ) : openPass !== null ? (
          <PassDrawer key={openPass.id} pass={openPass} onClose={() => setOpen(null)} />
        ) : null}
      </div>
    </div>
  );
});

function PassDrawer({ pass, onClose }: { pass: WireGatePass; onClose: () => void }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("hi") ? "hi" : "en";
  const qc = useQueryClient();
  const refusal = useRefusal();
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <aside className="sw-drawer" data-testid="pass-drawer" aria-label={pass.passNo}>
      <div className="dh">
        <div className="top">
          <h2>{pass.passNo}</h2>
          <span className={`sw-pill ${PASS_PILL[pass.status]}`}>{t(STATUS_KEY[pass.status])}</span>
          <button type="button" className="x" aria-label={t("stores.requests.close")} onClick={onClose}>×</button>
        </div>
        <span className="dim">
          {[t(pass.kind === "returnable" ? "stores.gate.returnable" : "stores.gate.nonReturnable"), pass.purpose === null ? null : t(`stores.gate.purposes.${pass.purpose}`),
            `${pass.store.name} → ${pass.party}`].filter((x) => x !== null).join(" · ")}
        </span>
        {pass.dueBack !== null && <span className={pass.status === "overdue" ? "pk-status no" : "dim"}>{t("stores.gate.dueBack", { date: dayLabel(pass.dueBack, lang) })}</span>}
        {pass.ref !== null && <span className="dim">{`${t(pass.ref.type === "supplier_return" ? "stores.gate.supplierReturn" : pass.ref.type === "scrap_sale" ? "stores.gate.scrapSale" : "stores.gate.writeOff")} · ${pass.ref.no}`}</span>}
      </div>
      <div className="db">
        <div className="gp-sec">
          <span className="tag">{t("stores.floor.passes.itemsTag")}</span>
          <div className="gp-items h"><span>{t("stores.requests.col.item")}</span><span style={{ textAlign: "right" }}>{t("stores.floor.passes.qty")}</span>
            <span style={{ textAlign: "right" }}>{t("stores.floor.passes.out")}</span><span style={{ textAlign: "right" }}>{t("stores.floor.passes.back")}</span></div>
          {pass.lines.map((l) => (
            <div key={l.itemId} className="gp-items l">
              <span>{l.itemName}</span><span className="n">{l.qty}</span><span className="n">{l.out}</span><span className="n">{l.back}</span>
            </div>
          ))}
        </div>
        <div className="gp-sec" data-testid="pass-scans">
          <span className="tag">{t("stores.floor.passes.scansTag")}</span>
          {pass.scans.length === 0 ? <span className="dim">{t("stores.floor.passes.noScans")}</span> : pass.scans.map((s, i) => (
            <div key={i} className="gp-scan">
              <span className={`dot ${s.kind === "close" ? "close" : ""}`} />
              <span>{`${t(`stores.gate.scanKind.${s.kind}`)} · ${s.by.name}${s.flag === "late" ? ` · ${t("stores.ticket.syncedLate")}` : ""}${s.reason === null ? "" : ` · ${s.reason}`}`}</span>
              <span className="when">{whenLabel(s.at, lang)}</span>
            </div>
          ))}
          <span className="pk-sub">{t("stores.floor.passes.raisedBy", { name: pass.raisedBy.name, when: whenLabel(pass.raisedAt, lang) })}</span>
        </div>
        {closing && (
          <div className="gp-form">
            <label className="span2">{t("stores.gate.reason")}
              <input className="in" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
            </label>
          </div>
        )}
      </div>
      <div className="df">
        {notice !== null && <span className="pk-status no" role="status" style={{ flexBasis: "100%" }}>{notice}</span>}
        <button type="button" className="sw-btn pri" onClick={() => { printPass(pass.id).catch(() => setNotice(t("stores.shelf.failed"))); }}>{t("stores.gate.printPass")}</button>
        {pass.status === "raised" && (closing ? (
          <>
            <button type="button" className="sw-btn" onClick={() => {
              closeGatePass(pass.id, reason).then(() => qc.invalidateQueries({ queryKey: ["stores", "gate-passes"] })).catch((e: unknown) => setNotice(refusal(e)));
            }}>{t("stores.gate.closePass")}</button>
            <button type="button" className="sw-btn" onClick={() => { setClosing(false); setReason(""); }}>{t("stores.ticket.cancel")}</button>
          </>
        ) : (
          <button type="button" className="sw-btn" onClick={() => setClosing(true)}>{t("stores.gate.closePass")}</button>
        ))}
      </div>
    </aside>
  );
}

const PURPOSES = ["repair", "calibration", "refill", "loan"] as const;
type Purpose = (typeof PURPOSES)[number];

/** A week from today, the IST calendar day, as the default due-back. */
function inAWeek(): string {
  return istToday(new Date(Date.now() + 7 * 86_400_000));
}

function NewPass({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const refusal = useRefusal();
  const form = useQuery({ queryKey: ["stores", "gate-pass-form"], queryFn: gatePassForm, retry: false });
  const [kind, setKind] = useState<"returnable" | "non_returnable">("returnable");
  const [storeId, setStoreId] = useState<string | null>(null);
  const [party, setParty] = useState("");
  const [purpose, setPurpose] = useState<Purpose>("repair");
  const [dueBack, setDueBack] = useState(inAWeek());
  const [lines, setLines] = useState<{ itemId: string; name: string; uom: string; qty: string }[]>([]);
  const [q, setQ] = useState("");
  const [source, setSource] = useState<WireGatePassSource | null>(null);
  const [made, setMade] = useState<WireGatePass | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const found = useQuery({ queryKey: ["stores", "search", q.trim()], queryFn: () => searchItems(q), enabled: q.trim().length >= 2 });
  const stores = form.data?.stores ?? [];
  const sources = form.data?.sources ?? [];
  const from = storeId ?? stores[0]?.id ?? null;

  const raise = (): void => {
    let body: GatePassRaise;
    if (kind === "returnable") {
      if (from === null) { setNotice(t("stores.shelf.failed")); return; }
      if (party.trim() === "") { setNotice(t("stores.gate.partyNeeded")); return; }
      const ls = lines.map((l) => ({ itemId: l.itemId, qty: Number(l.qty) })).filter((l) => l.qty > 0);
      if (ls.length === 0) { setNotice(t("stores.gate.addItems")); return; }
      body = { kind, storeId: from, purpose, party: party.trim(), dueBack, lines: ls };
    } else {
      if (source === null) { setNotice(t("stores.gate.refNeeded")); return; }
      body = { kind, refType: source.type, refId: source.id };
    }
    setBusy(true);
    setNotice(null);
    raiseGatePass(body)
      .then((p) => { setMade(p); return qc.invalidateQueries({ queryKey: ["stores", "gate-passes"] }); })
      .catch((e: unknown) => setNotice(refusal(e)))
      .finally(() => setBusy(false));
  };

  if (made !== null) {
    return (
      <aside className="sw-drawer" data-testid="stores-new-pass" aria-label={t("stores.gate.newPass")}>
        <div className="dh">
          <div className="top"><h2>{made.passNo}</h2><span className={`sw-pill ${PASS_PILL[made.status]}`}>{t(STATUS_KEY[made.status])}</span>
            <button type="button" className="x" aria-label={t("stores.requests.close")} onClick={() => onMade(made.id)}>×</button></div>
          <span className="dim">{`${made.party} · ${itemsLine(made)}`}</span>
        </div>
        <div className="db"><p role="status" className="pk-status ok" style={{ margin: 0 }}>{t("stores.gate.raised")}</p></div>
        <div className="df">
          {notice !== null && <span className="pk-status no" role="alert" style={{ flexBasis: "100%" }}>{notice}</span>}
          <button type="button" className="sw-btn pri" onClick={() => { printPass(made.id).catch(() => setNotice(t("stores.shelf.failed"))); }}>{t("stores.gate.printPass")}</button>
          <button type="button" className="sw-btn" onClick={() => onMade(made.id)}>{t("stores.floor.passes.close")}</button>
        </div>
      </aside>
    );
  }

  return (
    <aside className="sw-drawer" data-testid="stores-new-pass" aria-label={t("stores.gate.newPass")}>
      <div className="dh">
        <div className="top"><h2>{t("stores.gate.newPass")}</h2>
          <button type="button" className="x" aria-label={t("stores.requests.close")} onClick={onClose}>×</button></div>
      </div>
      <div className="db">
        <div className="gp-form">
          <div className="fld span2">
            <span>{t("stores.floor.passes.kind")}</span>
            <div role="radiogroup" aria-label={t("stores.floor.passes.kind")} className="gp-seg">
              {(["returnable", "non_returnable"] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => { setKind(k); setNotice(null); }}>
                  {t(k === "returnable" ? "stores.gate.returnable" : "stores.gate.nonReturnable")}
                </button>
              ))}
            </div>
          </div>
          {form.data === undefined && !form.isError ? (
            <span className="dim span2">{t("stores.requests.loading")}</span>
          ) : form.isError ? (
            <span className="pk-status no span2" role="status">{t(storesErrorCode(form.error) === "not_permitted" ? "stores.gate.notYourRole" : "stores.shelf.failed")}</span>
          ) : kind === "returnable" ? (
            <>
              <label>{t("stores.gate.from")}
                <select className="in" value={from ?? ""} onChange={(e) => setStoreId(e.target.value)}>
                  {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <label>{t("stores.gate.party")}
                <input className="in" value={party} onChange={(e) => setParty(e.target.value)} maxLength={200} />
              </label>
              <div className="fld span2">
                <span>{t("stores.gate.purpose")}</span>
                <div role="radiogroup" aria-label={t("stores.gate.purpose")} className="gp-seg four">
                  {PURPOSES.map((pp) => (
                    <button key={pp} type="button" role="radio" aria-checked={purpose === pp} onClick={() => setPurpose(pp)}>{t(`stores.gate.purposes.${pp}`)}</button>
                  ))}
                </div>
              </div>
              <label>{t("stores.gate.dueBackLabel")}
                <input className="in" type="date" value={dueBack} onChange={(e) => setDueBack(e.target.value)} />
              </label>
              <span className="gp-spacer" />
              <div className="fld span2">
                <span>{t("stores.floor.passes.itemsTag")}</span>
                {lines.map((l) => (
                  <div key={l.itemId} className="gp-line">
                    <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{l.name}</span>
                    <input className="in" inputMode="numeric" aria-label={`${t("stores.shelf.qty")} · ${l.name}`} value={l.qty}
                      onChange={(e) => setLines((ls) => ls.map((x) => (x.itemId === l.itemId ? { ...x, qty: e.target.value.replace(/\D/g, "") } : x)))} />
                    <span className="u">{l.uom}</span>
                    <button type="button" aria-label={`${t("stores.gate.remove")} · ${l.name}`} onClick={() => setLines((ls) => ls.filter((x) => x.itemId !== l.itemId))}>×</button>
                  </div>
                ))}
                <input className="in" type="search" aria-label={t("stores.floor.passes.addItem")} placeholder={t("stores.floor.passes.addItem")} value={q} onChange={(e) => setQ(e.target.value)} />
                {q.trim().length >= 2 && found.data !== undefined && (found.data.items.length === 0
                  ? <span className="dim">{t("stores.gate.noItem")}</span>
                  : (
                    <div className="gp-recs">
                      {found.data.items.slice(0, 8).map((it) => (
                        <button key={it.id} type="button" onClick={() => {
                          if (!lines.some((l) => l.itemId === it.id)) setLines((ls) => [...ls, { itemId: it.id, name: it.name, uom: it.baseUom, qty: "1" }]);
                          setQ("");
                        }}>{it.name}</button>
                      ))}
                    </div>
                  ))}
              </div>
            </>
          ) : sources.length === 0 ? (
            <span className="dim span2" role="status">{t("stores.gate.noRecords")}</span>
          ) : (
            <div className="fld span2">
              <span>{t("stores.gate.pickRecord")}</span>
              <span className="pk-sub" style={{ fontWeight: 400 }}>{t("stores.floor.passes.nonReturnableHint")}</span>
              <div role="radiogroup" aria-label={t("stores.gate.pickRecord")} className="gp-recs">
                {sources.map((s) => (
                  <button key={s.id} type="button" role="radio" aria-checked={source?.id === s.id} onClick={() => setSource(s)}>
                    <span><b>{s.no}</b>{` · ${s.party}`}</span>
                    <span className="s">{`${t(s.type === "supplier_return" ? "stores.gate.supplierReturn" : s.type === "scrap_sale" ? "stores.gate.scrapSale" : "stores.gate.writeOff")} · ${s.lines.map((l) => `${l.itemName} ${String(l.qty)}`).join(" · ")}`}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="df">
        {notice !== null && <span className="pk-status no" role="status" style={{ flexBasis: "100%" }}>{notice}</span>}
        <button type="button" className="sw-btn pri" disabled={busy || form.data === undefined} onClick={raise}>{t("stores.gate.raise")}</button>
        <button type="button" className="sw-btn" onClick={onClose}>{t("stores.ticket.cancel")}</button>
      </div>
    </aside>
  );
}
