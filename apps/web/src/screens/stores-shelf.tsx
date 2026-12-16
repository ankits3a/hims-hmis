import { useMemo, useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { getShelf, recordUse, saveCheck, shelfTickets, storesErrorCode, ticketsToReceive, undoUse } from "../lib/stores-api";
import { ApiError } from "../lib/api";
import type { WireShelfItem, WireShelfView, WireStoresShelf, WireTicket } from "@hmis/contracts";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresFind } from "../components/stores/stores-guide";
import { requestLabel } from "../lib/stores-request";
import {
  Qty, ReqNo, WARD_ROOT, WARD_STYLE, WardChips, WardHead, WardLoading, WardRefused, WardSearch, WardSheet, matchesWords, sinceWords, unitWord,
  shelfLine, useDockHeight, wardLang,
} from "./stores-ward-kit";
import type { ShelfNotice } from "./stores-ward-kit";
import { AskForStock } from "./stores-topup";

/**
 * #1154 phase 2, slice R6 — MY SHELF, the board's Shelf.dc.html (a ward's phone, 390 × 844; the same column on a desk).
 *
 * "My shelf" and the department · floor; the gold "Arriving now" card (request, porter on the way, minutes, Receive)
 * while something is in transit; chips All · Low · Out · Count due with their counts; a search over the shelf's items;
 * one row per item with its FULL name (it wraps, never cut), the quantity with its unit, one state pill (OK pine, Low
 * gold, Out red, "Used straight away" grey, "Count only" for durables) and one action (Used, Count or Ask); the big
 * "Ask for stock" pinned above the Stores agent. Every act stays as built (S1 #1111, S2 #1112): Used is two taps (the
 * row's Used, the sheet's Used) with Undo, Count saves a check, Ask raises a request (or adds to the one waiting for the
 * HOD). Department staff see no money. The server asks the department-scoped grant on every act.
 */
const KEY = (shelfId: string) => ["stores", "shelf", shelfId] as const;
const DAY_MS = 24 * 60 * 60 * 1000;
/** DECIDED (standard ward practice): a shelf item is counted at least once a month; never counted is due. */
const COUNT_EVERY_DAYS = 30;

type Mode =
  | { kind: "list" }
  | { kind: "used"; item: WireShelfItem }
  | { kind: "count"; only: WireShelfItem | null }
  | { kind: "ask"; add: WireShelfItem | null }
  | { kind: "requests" };
type Chip = "all" | "low" | "out" | "due";

const countOnly = (i: WireShelfItem): boolean => i.trackMode === "durable" || i.trackMode === "tagged";
const countDue = (i: WireShelfItem, now: number): boolean =>
  i.trackMode !== "expensed" && (i.lastCheckAt === null || now - new Date(i.lastCheckAt).getTime() > COUNT_EVERY_DAYS * DAY_MS);
const inChip = (i: WireShelfItem, chip: Chip, now: number): boolean =>
  chip === "all" ? true
    : chip === "due" ? countDue(i, now)
      : i.trackMode !== "expensed" && i.status === chip;

/** `/stores/shelf/$shelfId`: My shelf, framed (the Stores dock at its foot). */
export const StoresShelf = withStoresDock(function StoresShelf({ shelfId }: { shelfId: string }): React.ReactElement {
  return <ShelfScreen shelfId={shelfId} />;
});

export function ShelfScreen({ shelfId }: { shelfId: string }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { check } = useSearch({ strict: false }) as { check?: number | string };
  const [mode, setMode] = useState<Mode>(String(check) === "1" ? { kind: "count", only: null } : { kind: "list" });
  const [chip, setChip] = useState<Chip>("all");
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<ShelfNotice>(null);
  const shelf = useQuery({ queryKey: KEY(shelfId), queryFn: () => getShelf(shelfId), retry: false });
  const view = shelf.data;
  const work = view?.may.work === true;
  // The Arriving card names the request and the porter: the department's own to-receive list (S2b), matched by transfer.
  const coming = useQuery({ queryKey: ["stores", "to-receive"], queryFn: ticketsToReceive, retry: false, enabled: work && (view?.arriving.length ?? 0) > 0 });
  // "Out · asked": an Out item already on one of this shelf's open requests.
  const anyOut = (view?.items ?? []).some((i) => i.status === "out" && i.trackMode !== "expensed");
  const mine = useQuery({ queryKey: ["stores", "shelf-tickets", shelfId], queryFn: () => shelfTickets(shelfId), retry: false, enabled: anyOut });
  const dockH = useDockHeight();
  const refresh = (): Promise<void> => qc.invalidateQueries({ queryKey: KEY(shelfId) });
  const lang = wardLang(i18n.language);
  const now = Date.now();

  const asked = useMemo(() => {
    const open = (mine.data?.tickets ?? []).filter((tk) => tk.stage === "to_approve" || tk.stage === "to_pick" || tk.stage === "to_receive");
    return new Set(open.flatMap((tk) => tk.lines.map((l) => l.itemId)));
  }, [mine.data]);

  if (shelf.isError) {
    // Audit fix F4: a LOAD that failed never says "Could not save". 403 → not yours (and who to ask); 404 / not a shelf → not found.
    const code = storesErrorCode(shelf.error);
    const status = shelf.error instanceof ApiError ? shelf.error.status : null;
    return (
      <div data-testid="stores-shelf" className={WARD_ROOT} data-lang={lang} style={WARD_STYLE}>
        <WardHead screen="shelf" title={t("nav.storesMyShelf")} />
        <StoresFind />
        {code === "not_permitted"
          ? <WardRefused at={{ shelfId }} testId="shelf-refused" title={t("stores.shelf.cannotOpen")} />
          : (
            <div data-testid="shelf-refused" className="swd-card" role="status">
              <div className="ch"><div className="main"><span className="who">
                {t(status === 404 || code === "not_a_shelf" ? "stores.shelf.notFound" : status === null ? "stores.ticket.offline" : "stores.err.loadFailed")}
              </span></div></div>
              <div className="cf"><button type="button" className="swd-sec" onClick={() => window.history.back()}>{t("stores.shelf.back")}</button></div>
            </div>
          )}
      </div>
    );
  }
  if (view === undefined) {
    return (
      <div data-testid="stores-shelf" className={WARD_ROOT} data-lang={lang} style={WARD_STYLE} aria-busy="true">
        <WardHead screen="shelf" title={t("nav.storesMyShelf")} />
        <WardLoading />
      </div>
    );
  }
  const head = shelfLine(view.shelf);

  if (mode.kind === "ask") {
    return (
      <div data-testid="stores-shelf" className={WARD_ROOT} data-lang={lang} style={WARD_STYLE}>
        <WardHead screen="topup" title={t("stores.planner.title")} sub={head} />
        <AskForStock shelfId={view.shelf.id} label={head} items={view.items} add={mode.add} onBack={() => setMode({ kind: "list" })}
          onSent={(n) => { setNotice(n); setMode({ kind: "list" }); void refresh(); }} />
      </div>
    );
  }
  if (mode.kind === "requests") {
    return <MyRequests shelfId={view.shelf.id} head={head} onBack={() => setMode({ kind: "list" })} />;
  }

  const items = view.items.filter((i) => matchesWords(query, i.name, i.code));
  const shown = items.filter((i) => inChip(i, chip, now));
  const chips: { key: Chip; label: string; n: number; tone?: "gd" | "rd" }[] = [
    { key: "all", label: t("stores.ward.chip.all"), n: items.length },
    { key: "low", label: t("stores.ward.chip.low"), n: items.filter((i) => inChip(i, "low", now)).length, tone: "gd" },
    { key: "out", label: t("stores.ward.chip.out"), n: items.filter((i) => inChip(i, "out", now)).length, tone: "rd" },
    { key: "due", label: t("stores.ward.chip.due"), n: items.filter((i) => inChip(i, "due", now)).length },
  ];
  const ticketOf = (transferId: string): WireTicket | undefined => (coming.data?.tickets ?? []).find((tk) => tk.transfer?.id === transferId);

  return (
    <>
      <div data-testid="stores-shelf" className={WARD_ROOT} data-lang={lang} style={WARD_STYLE}>
        <WardHead screen="shelf" title={t("nav.storesMyShelf")} sub={head} tour="shelf-title" />
        {notice !== null && (
          <p role="status" className="swd-said" data-testid={notice.ticket === undefined ? undefined : "shelf-sent"} style={{ margin: 0 }}>
            <span>{notice.text}</span>{notice.ticket !== undefined && <> · <ReqNo id={notice.ticket.id} no={notice.ticket.indentNo} /></>}
          </p>
        )}
        {/* UX pass (walk finding 10): Arriving opens the counted Receive for this transfer — never a blind one-tap receipt. */}
        {view.arriving.map((a, n) => {
          const tk = ticketOf(a.transferId);
          const holder = tk?.custody?.holder ?? null;
          const parts = [
            tk === undefined ? t("stores.ward.arr.from", { name: a.fromName }) : requestLabel(tk.indentNo, i18n.language),
            holder !== null && (tk?.custody?.legs ?? 0) > 0 ? t("stores.ward.arr.porter", { name: holder.name }) : t("stores.ward.arr.onWay"),
            sinceWords(t, a.issuedAt, now),
          ];
          return (
            <div key={a.transferId} className="swd-arr" data-testid={`shelf-arriving-${a.transferId}`} data-tour={n === 0 ? "shelf-arriving" : undefined}>
              <div className="main">
                <span className="t">{t("stores.ward.arr.title")}</span>
                <span className="s" title={a.lines.map((l) => `${l.name} × ${String(l.qty)}`).join(", ")}>{parts.join(" · ")}</span>
              </div>
              {work && <Link to="/stores/receive" search={{ transfer: a.transferId }} className="swd-pri">{t("stores.shelf.receive")}</Link>}
            </div>
          );
        })}
        {view.items.length === 0 ? (
          <>
            <StoresFind />
            <StoresEmpty text={t("stores.shelf.empty")} hint={t("stores.shelf.emptyHint")}
              action={work ? <button type="button" className="gd-empty-act" onClick={() => setMode({ kind: "ask", add: null })}>{t("stores.planner.title")}</button> : undefined} />
          </>
        ) : (
          <>
            <WardSearch value={query} onChange={setQuery} label={t("stores.ward.shelf.search")} placeholder={t("stores.ward.shelf.search")} testId="shelf-search" />
            <WardChips chips={chips} chosen={chip} onChoose={setChip} label={t("stores.ward.chip.label")} tour="shelf-chips" />
            <div className="swd-list" data-tour="shelf-list" data-testid="shelf-list">
              {shown.length === 0
                ? <div className="swd-row" style={{ minHeight: 56 }}><span className="dim">{t("stores.ward.shelf.noMatch")}</span></div>
                : shown.map((i) => (
                  <ShelfRow key={i.itemId} i={i} work={work} asked={asked.has(i.itemId)}
                    onUsed={() => { setNotice(null); setMode({ kind: "used", item: i }); }}
                    onCount={() => { setNotice(null); setMode({ kind: "count", only: i }); }}
                    onAsk={() => { setNotice(null); setMode({ kind: "ask", add: i }); }} />
                ))}
            </div>
          </>
        )}
        <div className="swd-more">
          {work && view.items.some((i) => i.trackMode !== "expensed") && (
            <button type="button" className="swd-sec" onClick={() => { setNotice(null); setMode({ kind: "count", only: null }); }}>{t("stores.ward.count.all")}</button>
          )}
          <button type="button" className="swd-sec" onClick={() => setMode({ kind: "requests" })}>{t("stores.ward.mine.title")}</button>
          {/* S4a (#1114): the department's tagged units and the scanner that opens a passport. */}
          <Link to="/stores/asset" className="swd-link">{t("stores.assets.scanTitle")}</Link>
        </div>
        {mode.kind === "used" && <UsedSheet view={view} item={mode.item} onClose={() => { setMode({ kind: "list" }); void refresh(); }} />}
        {mode.kind === "count" && (
          <CountSheet view={view} only={mode.only} onClose={() => setMode({ kind: "list" })}
            onDone={(text) => { setNotice({ text }); setMode({ kind: "list" }); void refresh(); }} />
        )}
      </div>
      {work && (
        <div className="swd-askbar" style={{ bottom: dockH }}>
          <button type="button" className="swd-big" data-tour="shelf-ask" data-testid="shelf-ask" onClick={() => { setNotice(null); setMode({ kind: "ask", add: null }); }}>
            {t("stores.planner.title")}
          </button>
        </div>
      )}
    </>
  );
}

/**
 * One item: its full name, the quantity with the unit, one state pill, one action. The row keeps `white-space: nowrap` and
 * `overflow: hidden` inline (spec #1111 D20's locked test reads them); `stores-ward.css` lets the name and the state wrap.
 */
function ShelfRow({ i, work, asked, onUsed, onCount, onAsk }: {
  i: WireShelfItem; work: boolean; asked: boolean; onUsed: () => void; onCount: () => void; onAsk: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const expensed = i.trackMode === "expensed";
  const durable = countOnly(i);
  const statusPill = (
    <span className={`swd-pill ${i.status === "ok" ? "on stores-status" : i.status === "low" ? "gd stores-status low" : "rd stores-status out"}`}>
      {t(`stores.shelf.status.${i.status}`)}
    </span>
  );
  let action: React.ReactNode = null;
  if (work) {
    if (expensed) action = <button type="button" className="swd-act" onClick={onAsk}>{t("stores.ward.row.ask")}</button>;
    else if (durable) action = <button type="button" className="swd-act" onClick={onCount}>{t("stores.ward.row.count")}</button>;
    else if (i.onHand <= 0 && !asked) action = <button type="button" className="swd-act" onClick={onAsk}>{t("stores.ward.row.ask")}</button>;
    else action = <button type="button" className={i.onHand <= 0 ? "swd-act ghost" : "swd-act"} disabled={i.onHand <= 0} onClick={onUsed}>{t("stores.shelf.used")}</button>;
  }
  return (
    <div data-testid={`shelf-row-${i.itemId}`} className="swd-row" style={{ whiteSpace: "nowrap", overflow: "hidden" }}>
      <div className="main">
        <span className="nm">{i.name}</span>
        <span className="meta">
          {/* Audit fix F6: an item used on receipt always reads 0 on hand, so it shows a dash and "Used straight away", never "0 OK". */}
          {expensed ? <span className="q">—</span> : <Qty n={i.onHand} uom={i.baseUom} />}
          {expensed ? <span className="swd-pill">{t("stores.desk.track.expensed")}</span>
            : durable ? (
              <>
                {i.status !== "ok" && statusPill}
                <span className="swd-pill">{t(i.trackMode === "tagged" ? "stores.ward.row.taggedCountOnly" : "stores.ward.row.countOnly")}</span>
              </>
            ) : (
              <>
                {statusPill}
                {asked && i.status === "out" && <span className="swd-pill">{t("stores.ward.row.asked")}</span>}
              </>
            )}
        </span>
      </div>
      {action}
    </div>
  );
}

/** "Used": how many, − n +, then Used (the sheet's primary, the second tap); Undo right after, as built. */
function UsedSheet({ view, item, onClose }: { view: WireShelfView; item: WireShelfItem; onClose: () => void }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const [qty, setQty] = useState("1");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [rows, setRows] = useState<string[] | null>(null);
  const n = Number(qty);
  const valid = qty !== "" && Number.isInteger(n) && n >= 1;
  const unit = unitWord(valid ? n : 2, item.baseUom, i18n.language);
  const refuse = (e: unknown): void => {
    const code = storesErrorCode(e);
    setNotice({ ok: false, text: code === "more_than_on_hand" ? t("stores.shelf.moreThanOnHand")
      : code === "durable_not_used" ? t("stores.shelf.durable")
        : code === "not_permitted" ? t("stores.shelf.notYours") : t("stores.shelf.failed") });
  };
  return (
    <WardSheet testId="shelf-used-sheet" label={item.name} title={item.name} onClose={onClose}
      sub={<>{t("stores.shelf.onHand")}: <Qty n={item.onHand} uom={item.baseUom} /></>}
      foot={(
        <>
          {rows === null ? (
            <button type="button" className="swd-pri" disabled={busy || !valid} onClick={() => {
              setBusy(true);
              recordUse(view.shelf.id, item.itemId, n)
                .then((r) => { setRows(r.ledgerEntryIds); setNotice({ ok: true, text: t("stores.shelf.saved") }); })
                .catch(refuse).finally(() => setBusy(false));
            }}>{t("stores.shelf.used")}</button>
          ) : (
            <button type="button" className="swd-sec" disabled={busy} onClick={() => {
              setBusy(true);
              Promise.all(rows.map((rowId) => undoUse(view.shelf.id, rowId, "undone in the sheet")))
                .then(() => { setRows(null); setNotice({ ok: true, text: t("stores.shelf.undone") }); })
                .catch(refuse).finally(() => setBusy(false));
            }}>{t("stores.shelf.undo")}</button>
          )}
          <button type="button" className="swd-sec" onClick={onClose}>{t("stores.shelf.close")}</button>
        </>
      )}>
      <div className="swd-field">
        <span>{t("stores.ward.used.howMany")}</span>
        <div className="swd-stepper">
          <button type="button" aria-label="−" disabled={rows !== null || n <= 1} onClick={() => setQty(String(Math.max(1, n - 1)))}>−</button>
          <input className="in swd-num" inputMode="numeric" aria-label={t("stores.shelf.qty")} value={qty} disabled={rows !== null}
            onChange={(e) => setQty(e.target.value.replace(/\D/g, "").slice(0, 6))} />
          <button type="button" aria-label="+" disabled={rows !== null || (valid && n >= item.onHand)} onClick={() => setQty(String((valid ? n : 0) + 1))}>+</button>
          <span className="dim">{unit}</span>
        </div>
        {valid && n > item.onHand && <span className="bad">{t("stores.shelf.moreThanOnHand")}</span>}
      </div>
      {notice !== null && <p role="status" className={notice.ok ? "swd-said" : "swd-said no"} style={{ margin: 0 }}>{notice.text}</p>}
    </WardSheet>
  );
}

/** "Count": what is on the shelf now, per item (one, from its row; or every counted item). A shortfall is posted as use (S1). */
function CountSheet({ view, only, onClose, onDone }: { view: WireShelfView; only: WireShelfItem | null; onClose: () => void; onDone: (notice: string) => void }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const items = only !== null ? [only] : view.items.filter((i) => i.trackMode !== "expensed");
  const lines = Object.entries(counts).filter(([, v]) => v !== "").map(([itemId, v]) => ({ itemId, counted: Number(v) }));
  return (
    <WardSheet testId="shelf-count-sheet" label={t("stores.ward.count.title")} title={only !== null ? only.name : t("stores.ward.count.all")}
      sub={t("stores.ward.count.sub")} onClose={onClose}
      foot={(
        <>
          <button type="button" className="swd-pri" disabled={busy || lines.length === 0} onClick={() => {
            setBusy(true);
            saveCheck(view.shelf.id, lines)
              .then((r) => onDone(r.overBook.length > 0 ? t("stores.shelf.overBook") : t("stores.shelf.countSaved")))
              .catch((e: unknown) => setError(storesErrorCode(e) === "not_permitted" ? t("stores.shelf.notYours") : t("stores.shelf.failed")))
              .finally(() => setBusy(false));
          }}>{t("stores.shelf.saveCount")}</button>
          <button type="button" className="swd-sec" onClick={onClose}>{t("stores.shelf.back")}</button>
        </>
      )}>
      {items.map((i) => (
        <label key={i.itemId} className="swd-field">
          <span>{only !== null ? t("stores.ward.count.onShelf") : i.name}</span>
          <span className="with-unit">
            <input className="in swd-num" inputMode="numeric" aria-label={`${t("stores.shelf.counted")} · ${i.name}`} value={counts[i.itemId] ?? ""}
              onChange={(e) => setCounts((c) => ({ ...c, [i.itemId]: e.target.value.replace(/\D/g, "").slice(0, 7) }))} />
            <span className="u">{unitWord(2, i.baseUom, i18n.language)}</span>
          </span>
        </label>
      ))}
      {error !== null && <p role="alert" className="swd-said no" style={{ margin: 0 }}>{error}</p>}
    </WardSheet>
  );
}

/** "My requests": this shelf's newest requests, each number a link to its timeline (walk finding 5). */
function MyRequests({ shelfId, head, onBack }: { shelfId: string; head: string; onBack: () => void }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "shelf-tickets", shelfId], queryFn: () => shelfTickets(shelfId), retry: false });
  const tickets = q.data?.tickets ?? [];
  const tone = (stage: WireTicket["stage"]): string => (stage === "delivered" ? "on" : stage === "declined" || stage === "rejected" ? "rd" : stage === "to_receive" ? "gd" : "");
  return (
    <div data-testid="stores-shelf" className={WARD_ROOT} data-lang={wardLang(i18n.language)} style={WARD_STYLE}>
      <WardHead screen="shelf" title={t("stores.ward.mine.title")} sub={head} />
      <StoresFind />
      {q.isError && <p role="status" className="swd-said no" style={{ margin: 0 }}>{t("stores.shelf.notYours")}</p>}
      {q.data === undefined && !q.isError ? <WardLoading /> : tickets.length === 0 && !q.isError
        ? <StoresEmpty text={t("stores.ward.mine.none")} hint={t("stores.ward.mine.noneHint")} />
        : (
          <div data-testid="shelf-tickets" className="swd-list">
            {tickets.map((tk) => (
              <div key={tk.id} className="swd-row">
                <div className="main">
                  <span className="meta"><ReqNo id={tk.id} no={tk.indentNo} /><span className="dim">{sinceWords(t, tk.requestedAt)}</span></span>
                  <span className="nm">{tk.lines.map((l) => `${l.itemName} × ${String(l.qtyApproved ?? l.qtyBase)}`).join(", ")}</span>
                </div>
                <span className={`swd-pill ${tone(tk.stage)}`}>{t(`stores.ticket.stage.${tk.stage}`)}</span>
              </div>
            ))}
          </div>
        )}
      <div className="swd-actions"><button type="button" className="swd-sec" onClick={onBack}>{t("stores.shelf.back")}</button></div>
    </div>
  );
}

/**
 * A department person's `/stores` (not the store's Today): their shelf IS the page — one shelf opens it; several list
 * them, each a row that opens it (the board: My shelf is the ward's first Stores screen).
 */
export function MyShelfHome({ shelves }: { shelves: WireStoresShelf[] | undefined }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const lang = wardLang(i18n.language);
  if (shelves === undefined) {
    return (
      <div data-testid="stores-my-shelves" className={WARD_ROOT} data-lang={lang} style={WARD_STYLE} aria-busy="true">
        <WardHead screen="shelf" title={t("nav.storesMyShelf")} />
        <WardLoading />
      </div>
    );
  }
  if (shelves.length === 1) return <ShelfScreen shelfId={shelves[0]!.id} />;
  return (
    <div data-testid="stores-my-shelves" className={WARD_ROOT} data-lang={lang} style={WARD_STYLE}>
      <WardHead screen="shelf" title={t("nav.storesMyShelf")} sub={t("stores.ward.shelf.pick")} />
      <StoresFind />
      <div className="swd-list" data-tour="stores-my-shelves">
        {shelves.map((s) => (
          <Link key={s.id} to="/stores/shelf/$shelfId" params={{ shelfId: s.id }} className="swd-row" style={{ color: "inherit", textDecoration: "none" }}>
            <span className="main"><span className="nm">{shelfLine(s)}</span><span className="sub2">{s.name}</span></span>
            <span className="swd-act" aria-hidden="true">{t("stores.ward.shelf.open")}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
