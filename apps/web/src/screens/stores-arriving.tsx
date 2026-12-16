import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { deliverTicket, getShelf, myShelves, storesErrorCode, ticketsToReceive } from "../lib/stores-api";
import type { DeliverLine } from "../lib/stores-api";
import type { WireTicket } from "@hmis/contracts";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresFind } from "../components/stores/stores-guide";
import { ScanOrType } from "./stores-assets";
import {
  ReqNo, WARD_ROOT, WARD_STYLE, WardHead, WardLoading, WardOffline, WardSearch, matchesWords, refusalWords, sinceWords, unitWord, wardLang,
} from "./stores-ward-kit";

/**
 * #1154 phase 2, slice R6 — ARRIVING (`/stores/receive`): what is coming to my shelf, one card per request — its number,
 * what it carries, the porter and the minutes on the way. Tapping a card opens its RECEIVE SHEET in place: per line what
 * was asked, what was sent and what I received (prefilled with what was sent), a shortfall said in a sentence, and the one
 * primary. One request (or the one a Now card names, `?ticket=` / `?transfer=`) is open already.
 *
 * Every act is as built (S2b #1112, D24): fewer received than sent makes the rest "Short"; one tap on the word makes it
 * "Wrong", then "Damaged" (the three choices are in plain sight under the line too); a tagged line is received by scanning
 * the units that came (S4b #1114). Locked tests read the old words: #1112 D24 ("Accept", "Short", "Wrong", "Confirm", the row
 * on one line inline) and #1154 D10 job 5 ("Confirm" on the only request, 2 taps from home) — so the primary reads Confirm.
 */
type Remainder = "short" | "wrong" | "damaged";
const REMAINDERS: readonly Remainder[] = ["short", "wrong", "damaged"];

const itemsOf = (tk: WireTicket): string =>
  tk.lines.filter((l) => (l.qtyIssued ?? 0) > 0).map((l) => `${l.itemName} × ${String(l.qtyIssued ?? 0)}`).join(", ");

export const StoresReceive = withStoresDock(function StoresReceive(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const focus = useSearch({ strict: false }) as { ticket?: string; transfer?: string };
  const [query, setQuery] = useState("");
  const q = useQuery({ queryKey: ["stores", "to-receive"], queryFn: ticketsToReceive, retry: false });
  // The minutes on the way: each of my shelves says when its arriving transfers left the store (S1's shelf read).
  const shelves = useQuery({ queryKey: ["stores", "my-shelves"], queryFn: myShelves, retry: false, enabled: (q.data?.tickets.length ?? 0) > 0 });
  const views = useQueries({
    queries: (shelves.data?.shelves ?? []).map((s) => ({ queryKey: ["stores", "shelf", s.id], queryFn: () => getShelf(s.id), retry: false })),
  });
  const leftAt = useMemo(() => {
    const m = new Map<string, string>();
    for (const v of views) for (const a of v.data?.arriving ?? []) m.set(a.transferId, a.issuedAt);
    return m;
  }, [views]);
  const isFocus = (tk: WireTicket): boolean => tk.id === focus.ticket || (focus.transfer !== undefined && tk.transfer?.id === focus.transfer);
  const tickets = [...(q.data?.tickets ?? [])].sort((a, b) => Number(isFocus(b)) - Number(isFocus(a)));
  const shown = tickets.filter((tk) => matchesWords(query, tk.indentNo.slice(-4), tk.shelf.name, tk.source.name, itemsOf(tk), tk.custody?.holder?.name));
  const [open, setOpen] = useState<string | null>(null);
  const single = tickets.length === 1 ? tickets[0]!.id : null;
  const opened = open ?? tickets.find(isFocus)?.id ?? single;

  return (
    <div data-testid="stores-receive" className={WARD_ROOT} data-lang={wardLang(i18n.language)} style={WARD_STYLE}>
      <WardOffline />
      <WardHead screen="arriving" title={t("nav.storesArriving")} sub={t("stores.ward.arr.sub")} tour="arriving-title" />
      {q.isError ? (
        <>
          <StoresFind />
          <p role="alert" className="swd-said no" style={{ margin: 0 }}>{t(storesErrorCode(q.error) === "not_permitted" ? "stores.ticket.notYourDept" : "stores.err.loadFailed")}</p>
        </>
      ) : q.data === undefined ? <WardLoading /> : tickets.length === 0 ? (
        <>
          <StoresFind />
          <StoresEmpty text={t("stores.ticket.nothingToReceive")} hint={t("stores.ticket.emptyReceiveHint")}
            action={<Link to="/stores/topup" className="gd-empty-act">{t("nav.storesAskStock")}</Link>} />
        </>
      ) : (
        <>
          <WardSearch value={query} onChange={setQuery} label={t("stores.ward.arr.search")} placeholder={t("stores.ward.arr.search")} testId="arriving-search" />
          <div data-tour="arriving-list" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {shown.length === 0 && <p className="dim" style={{ margin: 0 }}>{t("stores.ward.noMatch")}</p>}
            {shown.map((tk) => (
              <ReceiveCard key={tk.id} ticket={tk} focused={isFocus(tk)} open={opened === tk.id} leftAt={tk.transfer === null ? undefined : leftAt.get(tk.transfer.id)}
                onToggle={() => setOpen(opened === tk.id ? "" : tk.id)} />
            ))}
          </div>
        </>
      )}
    </div>
  );
});

function ReceiveCard({ ticket, focused, open, leftAt, onToggle }: {
  ticket: WireTicket; focused: boolean; open: boolean; leftAt: string | undefined; onToggle: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => { if (focused) ref.current?.scrollIntoView?.({ block: "center" }); }, [focused]);
  const holder = ticket.custody?.holder ?? null;
  const moving = holder !== null && (ticket.custody?.legs ?? 0) > 0;
  const where = moving ? t("stores.ward.arr.porter", { name: holder.name }) : t("stores.ward.arr.packed");
  const when = leftAt === undefined ? t("stores.ward.arr.asked", { when: sinceWords(t, ticket.clockFrom) }) : sinceWords(t, leftAt);
  return (
    <section ref={ref} className="swd-card" data-testid={`receive-${ticket.id}`} data-focused={focused ? "true" : undefined} data-open={open ? "true" : undefined}>
      <div className="ch">
        <div className="main">
          <span className="top">
            <ReqNo id={ticket.id} no={ticket.indentNo} />
            <span className={`swd-pill ${moving ? "gd" : ""}`}>{where}</span>
            <span className="dim" style={{ fontSize: 13 }}>{when}</span>
          </span>
          <span className="items">{itemsOf(ticket)}</span>
          <span className="s">{t("stores.ward.arr.fromTo", { from: ticket.source.name, to: ticket.shelf.name })}</span>
        </div>
        {!open && <button type="button" className="swd-pri" onClick={onToggle}>{t("stores.shelf.receive")}</button>}
      </div>
      {open && <ReceiveSheet ticket={ticket} onClose={onToggle} />}
    </section>
  );
}

/** The receive sheet: asked · sent · received per line, the rest said in a sentence, Confirm. */
function ReceiveSheet({ ticket, onClose }: { ticket: WireTicket; onClose: () => void }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const issuedLines = ticket.lines.filter((l) => (l.qtyIssued ?? 0) > 0);
  const [got, setGot] = useState<Record<number, number>>({});
  const [kind, setKind] = useState<Record<number, Remainder>>({});
  const [said, setSaid] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // S4b (#1114, edge case 1): a line of tagged units is received by scanning the units that arrived; the rest is the short.
  const [scans, setScans] = useState<Record<number, string[]>>({});
  const [scanning, setScanning] = useState<number | null>(null);
  const scanUnit = (lineIdx: number, units: { id: string; tagNo: string }[], code: string): void => {
    const c = code.trim().toUpperCase();
    const hit = units.filter((u) => u.tagNo === c || (c.length === 4 && u.tagNo.endsWith(c)));
    if (hit.length !== 1) { setSaid({ ok: false, text: t(hit.length === 0 ? "stores.assets.notOnTicket" : "stores.ticket.twoMatch") }); return; }
    setSaid(null);
    setScans((x) => ({ ...x, [lineIdx]: [...new Set([...(x[lineIdx] ?? []), hit[0]!.id])] }));
  };
  const gotOf = (l: WireTicket["lines"][number]): number => {
    const issued = l.qtyIssued ?? 0;
    // Until the first scan the whole line counts as arrived (the server reads no scans the same way).
    if ((l.units ?? []).length > 0 && (scans[l.lineIdx] ?? []).length > 0) return Math.min(issued, scans[l.lineIdx]!.length);
    return got[l.lineIdx] ?? issued;
  };
  const confirm = (): void => {
    const lines: DeliverLine[] = issuedLines.map((l) => {
      const issued = l.qtyIssued ?? 0;
      const accepted = gotOf(l);
      const rest = issued - accepted;
      const units = scans[l.lineIdx];
      const base = { lineIdx: l.lineIdx, accepted, ...(units !== undefined && units.length > 0 && (l.units ?? []).length > 0 ? { unitIds: units } : {}) };
      return rest > 0 ? { ...base, [kind[l.lineIdx] ?? "short"]: rest } : base;
    });
    setBusy(true);
    deliverTicket(ticket.id, lines)
      .then(() => { setSaid({ ok: true, text: t("stores.ward.arr.received") }); return qc.invalidateQueries({ queryKey: ["stores", "to-receive"] }); })
      .catch((e: unknown) => setSaid({ ok: false, text: refusalWords(t, e) }))
      .finally(() => setBusy(false));
  };
  const sentences = issuedLines.flatMap((l) => {
    const rest = (l.qtyIssued ?? 0) - gotOf(l);
    if (rest <= 0) return [];
    const k = kind[l.lineIdx] ?? "short";
    return [t(`stores.ward.recv.say.${k}`, { item: l.itemName, n: rest, unit: unitWord(rest, l.baseUom, i18n.language) })];
  });
  return (
    <>
      <div className="cb">
        <div className="swd-lines recv">
          <div className="lh" data-testid="receive-head">
            <span>{t("stores.ticket.item")}</span><span className="r">{t("stores.ticket.asked")}</span>
            <span className="r">{t("stores.ward.arr.sent")}</span><span className="r">{t("stores.ward.arr.got")}</span>
          </div>
          {issuedLines.map((l) => {
            const issued = l.qtyIssued ?? 0;
            const accepted = gotOf(l);
            const unitLine = (l.units ?? []).length > 0;
            const rest = issued - accepted;
            const word: Remainder | "accept" = rest > 0 ? (kind[l.lineIdx] ?? "short") : "accept";
            const set = (n: number): void => setGot((c) => ({ ...c, [l.lineIdx]: Math.min(issued, Math.max(0, n)) }));
            return (
              <div key={l.lineIdx}>
                {/* One line inline (spec #1112 D24, locked): the name and the choices wrap inside it (`stores-ward.css`). */}
                <div data-testid={`receive-line-${String(l.lineIdx)}`} className="ln" style={{ whiteSpace: "nowrap", overflow: "hidden" }}>
                  <span className="nm">{l.itemName}<span className="u">{unitWord(2, l.baseUom, i18n.language)}</span></span>
                  <span className="n">{String(l.qtyApproved ?? l.qtyBase)}</span>
                  <span className="n">{String(issued)}</span>
                  {unitLine ? (
                    <span data-testid={`receive-scanned-${String(l.lineIdx)}`} className={rest > 0 ? "n short" : "n"} style={{ fontWeight: 700 }}>{String(accepted)}</span>
                  ) : (
                    <input type="number" inputMode="numeric" min={0} max={issued} className="in swd-num" aria-label={`${t("stores.ward.arr.got")} · ${l.itemName}`}
                      value={accepted} onChange={(e) => set(Number(e.target.value.replace(/\D/g, "") || "0"))} />
                  )}
                  <span className="more">
                    {unitLine ? (
                      <button type="button" className="swd-sec" aria-label={`${t("stores.assets.scanUnit")} · ${l.itemName}`}
                        onClick={() => setScanning(scanning === l.lineIdx ? null : l.lineIdx)}>{t("stores.assets.scanShort")}</button>
                    ) : (
                      <button type="button" className="swd-sec" disabled={accepted <= 0} aria-label={`${t("stores.ux.oneLess")} · ${l.itemName}`}
                        onClick={() => set(accepted - 1)}>−1</button>
                    )}
                    {rest > 0 ? (
                      <button type="button" className="swd-sec" style={{ color: "#7a4c08", borderColor: "var(--gold-line)" }}
                        onClick={() => setKind((c) => ({ ...c, [l.lineIdx]: REMAINDERS[(REMAINDERS.indexOf(word as Remainder) + 1) % REMAINDERS.length]! }))}>
                        <span>{String(rest)}</span> <span>{t(`stores.ticket.status.${word}`)}</span>
                      </button>
                    ) : <span className="swd-pill on">{t("stores.ticket.status.accept")}</span>}
                  </span>
                </div>
                {unitLine && scanning === l.lineIdx && (
                  <div data-testid={`receive-scan-${String(l.lineIdx)}`} style={{ display: "flex", flexDirection: "column", gap: 6, paddingBottom: 8 }}>
                    <span style={{ fontSize: 14 }}>{t("stores.assets.scannedOf", { n: (scans[l.lineIdx] ?? []).length, m: issued })}</span>
                    <ScanOrType label={t("stores.assets.scanUnit")} onCode={(c) => scanUnit(l.lineIdx, l.units ?? [], c)} />
                  </div>
                )}
                {rest > 0 && (
                  <div className="swd-field" style={{ paddingBottom: 8 }}>
                    <span>{`${t("stores.ux.restIs")} ${String(rest)}`}</span>
                    <div className="swd-seg" role="radiogroup" aria-label={`${t("stores.ux.restIs")} · ${l.itemName}`}>
                      {REMAINDERS.map((k) => (
                        <button key={k} type="button" role="radio" aria-checked={word === k} onClick={() => setKind((c) => ({ ...c, [l.lineIdx]: k }))}>
                          {t(`stores.ticket.status.${k}`)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {sentences.length > 0 && <div className="swd-sentence" data-testid="receive-sentence">{sentences.map((s) => <p key={s} style={{ margin: 0 }}>{s}</p>)}</div>}
        {said !== null && <p role={said.ok ? "status" : "alert"} className={said.ok ? "swd-said" : "swd-said no"} style={{ margin: 0 }}>{said.text}</p>}
      </div>
      {said?.ok !== true && (
        <div className="cf">
          <button type="button" className="swd-pri" disabled={busy} onClick={confirm}>{t("stores.ticket.confirm")}</button>
          <button type="button" className="swd-sec" onClick={onClose}>{t("stores.ward.close")}</button>
        </div>
      )}
    </>
  );
}
