import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { PaperScreen } from "../components/paper-screen";
import { StoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresGuideFrame, StoresHelp } from "../components/stores/stores-guide";
import { SubmitButton } from "../components/submit-button";
import { getStock, getStockItem, setPar, storesErrorCode } from "../lib/stores-api";
import { requestLabel } from "../lib/stores-request";
import { SearchIcon, useSlashFocus } from "./stores-today";
import "./stores-work.css";
import type { StoresStockState, WireStockItem, WireStockMove, WireStockRow, WireStoresStock } from "@hmis/contracts";

/**
 * #1154 (spec item 4, slice R2) — STOCK: the board's Stock artboard, 1:1 in the house frame.
 *
 * Search first (name, code or other name; `/` puts the cursor there), the item group and the store looked at (the
 * central store unless another is chosen), chips with live counts (All · Running low · Out · Expiring in 60 days · Not
 * moved in 90 days · Equipment with tags; gold only for Running low and Out, and only above 0), one compact list: in the
 * store, at the wards, on the way, the usual stock (order when below – fill up to) as a bar, and the state as a word on
 * its colour. A row opens the item's drawer (`?item=` opens it from a link, e.g. Today's "Running low"): where it is,
 * what is on its way under which request, the last moves (who gave, who got — the ledger's own rows), the usual stock
 * at that store (editable for whoever keeps the masters; `POST /stores/par` asks again), and the item's actions — Ask
 * to buy (the existing purchase request, the item filled), Give to a ward (the pick list), Edit item (Setup).
 *
 * The materials head and the storekeeper reach it from the menu; whoever holds `materials.stock.read` may read it.
 */
type Chip = "all" | "low" | "out" | "expiring" | "idle" | "tagged";
const CHIPS: readonly Chip[] = ["all", "low", "out", "expiring", "idle", "tagged"];
const inChip = (c: Chip, r: WireStockRow): boolean =>
  c === "all" || (c === "low" && r.state === "low") || (c === "out" && r.state === "out") || (c === "expiring" && r.expiring60)
  || (c === "idle" && r.notMoved90) || (c === "tagged" && r.tagged);
const TONE: Record<StoresStockState, "gr" | "gd" | "rd" | ""> = { ok: "gr", low: "gd", out: "rd", none: "" };
const BAR: Record<StoresStockState, string> = { ok: "var(--green)", low: "var(--gold)", out: "var(--red)", none: "var(--faint)" };

export function stockMatches(r: WireStockRow, needle: string): boolean {
  return needle === "" || r.name.toLowerCase().includes(needle) || r.code.toLowerCase().includes(needle) || (r.group ?? "").toLowerCase().includes(needle);
}

export function StoresStock(): React.ReactElement {
  const { t } = useTranslation();
  const search = useSearch({ strict: false }) as { item?: string; q?: string };
  const navigate = useNavigate();
  const [storeId, setStoreId] = useState<string | undefined>(undefined);
  const list = useQuery({ queryKey: ["stores", "stock", storeId ?? ""], queryFn: () => getStock(storeId), retry: false });
  const [query, setQuery] = useState(search.q ?? "");
  const [group, setGroup] = useState("");
  const [chip, setChip] = useState<Chip>("all");
  const [openId, setOpenId] = useState<string | null>(search.item ?? null);
  useEffect(() => { if (search.item !== undefined) setOpenId(search.item); }, [search.item]);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef);

  const data: WireStoresStock | undefined = list.data;
  const needle = query.trim().toLowerCase();
  const found = useMemo(() => (data?.items ?? []).filter((r) => stockMatches(r, needle) && (group === "" || r.groupId === group)), [data, needle, group]);
  const counts = Object.fromEntries(CHIPS.map((c) => [c, found.filter((r) => inChip(c, r)).length])) as Record<Chip, number>;
  const shown = found.filter((r) => inChip(chip, r));
  const close = (): void => {
    setOpenId(null);
    if (search.item !== undefined) void navigate({ to: "/stores/stock", search: {}, replace: true });
  };

  return (
    <PaperScreen testId="stores-stock" style={{ padding: "22px clamp(16px, 2vw, 24px) 0", gap: 14, maxWidth: "100%", boxSizing: "border-box", overflowX: "clip" }}>
      <StoresGuideFrame>
      <div className="stw wide">
        <div className="stw-head">
          <div className="stw-title inline">
            <h1>{t("stores.stock.title")}</h1>
            {data !== undefined && <span data-testid="stock-count">{t("stores.stock.count", { count: data.items.length })}</span>}
          </div>
          <span className="grow" />
          {data?.may.setUsual === true && <Link to="/stores/setup" search={{ tab: "par" }} className="stw-btn">{t("stores.stock.usualLevels")}</Link>}
          {data?.may.editItem === true && <Link to="/stores/setup" search={{ tab: "items" }} className="stw-btn pri">{`+ ${t("stores.stock.newItem")}`}</Link>}
          <StoresHelp screen="stock" />
        </div>

        <div className="stw-find">
          <label className="stw-search">
            <span className="sr-only">{t("stores.stock.searchLabel")}</span>
            <SearchIcon />
            <input ref={searchRef} className="stw-bare" type="search" autoComplete="off" data-testid="stock-search" placeholder={t("stores.stock.search")} value={query}
              onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query !== "") { e.stopPropagation(); setQuery(""); } }} />
            <span className="kb" aria-hidden="true">/</span>
          </label>
          <select className="stw-pick" aria-label={t("stores.stock.groupLabel")} data-testid="stock-group" value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">{t("stores.stock.anyGroup")}</option>
            {(data?.groups ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
          {data !== undefined && data.stores.length > 1 && (
            <select className="stw-pick" aria-label={t("stores.stock.storeLabel")} data-testid="stock-store" value={data.store?.id ?? ""} onChange={(e) => setStoreId(e.target.value)}>
              {data.stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
        </div>

        <div className="stw-chips" role="group" aria-label={t("stores.stock.chips")}>
          {CHIPS.map((c) => (
            <button key={c} type="button" className={(c === "low" || c === "out") && counts[c] > 0 ? "stw-chip warn" : "stw-chip"} aria-pressed={chip === c}
              data-testid={`stock-chip-${c}`} onClick={() => setChip(c)}>
              {t(`stores.stock.chip.${c}`)}<b>{counts[c]}</b>
            </button>
          ))}
        </div>

        <section className="stw-list solo" aria-label={t("stores.stock.title")} data-tour="stock-list">
          <div className="stw-grid stk-grid stw-colhead">
            <span>{t("stores.stock.col.item")}</span><span>{t("stores.stock.col.inStore")}</span><span>{t("stores.stock.col.atWards")}</span>
            <span>{t("stores.stock.col.onWay")}</span><span>{t("stores.stock.col.usual")}</span><span>{t("stores.stock.col.state")}</span>
          </div>
          <div className="stw-rows" data-testid="stock-rows">
            {list.isError ? <p className="stw-empty" role="alert">{t("stores.stock.failed")}</p>
              : data === undefined ? <p className="stw-empty">{t("app.loading")}</p>
              : data.items.length === 0 ? (
                <StoresEmpty text={t("stores.stock.empty")} hint={t(data.may.editItem ? "stores.stock.emptyHint" : "stores.stock.emptyHintKeeper")}
                  action={data.may.editItem
                    ? <Link to="/stores/bulk" className="gd-empty-act">{t("stores.stock.emptyAct")}</Link>
                    : <Link to="/stores" className="gd-empty-act">{t("stores.stock.emptyActKeeper")}</Link>} />
              )
              : shown.length === 0 ? (
                <StoresEmpty text={t("stores.stock.noMatch")}
                  action={<button type="button" className="gd-empty-act" onClick={() => { setQuery(""); setGroup(""); setChip("all"); }}>{t("stores.stock.showAll")}</button>} />
              )
              : shown.map((r) => <StockRow key={r.itemId} r={r} open={r.itemId === openId} onOpen={() => setOpenId(r.itemId)} />)}
          </div>
          {data !== undefined && data.items.length > 0 && (
            <div className="stw-foot" data-testid="stock-shown">
              {needle === "" ? t("stores.stock.shown", { n: shown.length, total: data.items.length }) : t("stores.stock.shownFor", { n: shown.length, total: data.items.length, q: query.trim() })}
            </div>
          )}
        </section>
      </div>
      </StoresGuideFrame>
      {openId !== null && data !== undefined && <StockDrawer itemId={openId} storeId={storeId} stock={data} onClose={close} />}
      <StoresDock />
    </PaperScreen>
  );
}

function usualWords(t: TFunction, r: WireStockRow): string {
  return r.usual === null ? t("stores.stock.notSet") : `${String(r.usual.reorderBase)}–${String(r.usual.maxBase)}`;
}

function StockRow({ r, open, onOpen }: { r: WireStockRow; open: boolean; onOpen: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const fill = r.usual === null || r.usual.maxBase <= 0 ? 0 : Math.min(100, Math.round((100 * Math.max(0, r.inStore)) / r.usual.maxBase));
  return (
    <button type="button" className={open ? "stw-grid stk-grid stw-row stk-row open" : "stw-grid stk-grid stw-row stk-row"} data-testid={`stock-row-${r.itemId}`} onClick={onOpen}
      aria-label={`${r.name}, ${t(`stores.stock.state.${r.state}`)}`}>
      <span className="stw-what"><b>{r.name}</b><span>{[r.code, r.group].filter((x) => x !== null && x !== "").join(" · ")}</span></span>
      <span className="stk-qty">
        <span className="stw-num"><span className="lbl">{`${t("stores.stock.col.inStore")} `}</span>{r.inStore}</span>
        <span className="stw-num dim"><span className="lbl">{`${t("stores.stock.col.atWards")} `}</span>{r.departments}</span>
        <span className="stw-num dim"><span className="lbl">{`${t("stores.stock.col.onWay")} `}</span>{r.inTransit}</span>
      </span>
      <span className="stw-usual">
        <span>{usualWords(t, r)}</span>
        <span className="stw-bar"><i style={{ width: `${String(fill)}%`, background: BAR[r.state] }} /></span>
      </span>
      <span><span className={`stw-pill ${TONE[r.state]}`}>{t(`stores.stock.state.${r.state}`)}</span></span>
    </button>
  );
}

const lastsWords = (t: TFunction, days: number | null): string | null =>
  days === null ? null : days < 1 ? t("stores.stock.drawer.lastsLess") : t("stores.stock.drawer.lasts", { count: days });

function moveWhen(at: string, lang: string): string {
  const d = new Date(at);
  const loc = lang.startsWith("hi") ? "hi-IN" : "en-IN";
  const day = (x: Date): string => x.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const now = new Date();
  if (day(d) === day(now)) return d.toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
  if (now.getTime() - d.getTime() < 6 * 24 * 60 * 60_000) return d.toLocaleDateString(loc, { weekday: "short", timeZone: "Asia/Kolkata" });
  return d.toLocaleDateString(loc, { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}

export function moveWords(t: TFunction, lang: string, m: WireStockMove): string {
  const req = m.indentNo === null ? "" : ` (${requestLabel(m.indentNo, lang)})`;
  return t(`stores.stock.move.${m.kind}`, { place: m.place, other: m.other ?? "", req, by: m.by.name, doc: m.docNo ?? "" });
}

function StockDrawer({ itemId, storeId, stock, onClose }: { itemId: string; storeId: string | undefined; stock: WireStoresStock; onClose: () => void }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["stores", "stock", "item", itemId, storeId ?? ""], queryFn: () => getStockItem(itemId, storeId), retry: false });
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, [onClose]);
  const d: WireStockItem | undefined = q.data;
  const r = d?.row ?? stock.items.find((x) => x.itemId === itemId);
  const storeName = stock.store?.name ?? "";
  return (
    <aside className="stk-drawer" data-testid="stock-drawer" aria-label={r?.name ?? ""}>
      <div className="dh">
        <div className={`ico ${r === undefined ? "" : TONE[r.state]}`} aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M5 7h14l-1.2 12.2a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8z" /><path d="M9 7V5a3 3 0 0 1 6 0v2" /></svg>
        </div>
        <div className="t">
          <h2>{r?.name ?? ""}</h2>
          {r !== undefined && <span className="sub">{[r.code, r.group, t(`stores.stock.track.${r.trackMode}`), r.baseUom].filter((x) => x !== null && x !== "").join(" · ")}</span>}
          {r !== undefined && (
            <span className={`stw-pill ${TONE[r.state]}`} data-testid="stock-drawer-state">
              {[t(`stores.stock.state.${r.state}`), d === undefined ? null : lastsWords(t, d.lastsDays)].filter((x) => x !== null).join(" · ")}
            </span>
          )}
        </div>
        <button type="button" className="x" aria-label={t("stores.stock.drawer.close")} onClick={onClose}>×</button>
      </div>
      <div className="db">
        {d === undefined ? <p className="dim">{q.isError ? t("stores.stock.failed") : t("stores.stock.drawer.loading")}</p> : (
          <>
            <section data-testid="stock-where">
              <h3 className="sh">{t("stores.stock.drawer.where", { n: d.places.reduce((n, p) => n + p.qty, 0) + d.row.inTransit })}</h3>
              {d.places.map((p) => <div key={p.id} className="place"><span>{p.name}</span><b>{p.qty}</b></div>)}
              {d.transit.map((w, i) => (
                <div key={`${w.indentId ?? "back"}-${String(i)}`} className="place">
                  <span>{w.indentNo === null ? t("stores.stock.drawer.comingBack") : t("stores.stock.drawer.onWayReq", { request: requestLabel(w.indentNo, i18n.language) })}</span>
                  <b>{w.qty}</b>
                </div>
              ))}
            </section>
            <section data-testid="stock-moves">
              <h3 className="sh">{t("stores.stock.drawer.moves")}</h3>
              {d.moves.length === 0 ? <p className="dim">{t("stores.stock.drawer.noMoves")}</p> : d.moves.map((m, i) => (
                <div key={`${m.at}-${String(i)}`} className="move">
                  <span className="when">{moveWhen(m.at, i18n.language)}</span>
                  <span>{moveWords(t, i18n.language, m)}</span>
                  <span className={m.kind === "supplier" || m.kind === "opening" ? "qty gr" : m.kind === "counted" || m.kind === "adjusted" ? "qty gd" : "qty"}>
                    {m.qty > 0 ? `+${String(m.qty)}` : `−${String(-m.qty)}`}
                  </span>
                </div>
              ))}
            </section>
            <Usual item={d} storeId={stock.store?.id ?? null} storeName={storeName} canSet={stock.may.setUsual}
              onSaved={() => { void qc.invalidateQueries({ queryKey: ["stores", "stock"] }); }} />
          </>
        )}
      </div>
      {r !== undefined && (stock.may.askToBuy || stock.may.give || stock.may.editItem) && (
        <div className="df">
          {stock.may.askToBuy && <Link to="/stores/buy" search={{ tab: "ask", item: r.itemId }} className="pri" data-testid="stock-ask-to-buy">{t("stores.stock.drawer.askToBuy")}</Link>}
          {stock.may.give && <Link to="/stores/pick" data-testid="stock-give">{t("stores.stock.drawer.give")}</Link>}
          {stock.may.editItem && <Link to="/stores/setup" search={{ tab: "items", q: r.code }} data-testid="stock-edit">{t("stores.stock.drawer.edit")}</Link>}
        </div>
      )}
    </aside>
  );
}

function Usual({ item, storeId, storeName, canSet, onSaved }: { item: WireStockItem; storeId: string | null; storeName: string; canSet: boolean; onSaved: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const u = item.row.usual;
  const [below, setBelow] = useState(u === null ? "" : String(u.reorderBase));
  const [upTo, setUpTo] = useState(u === null ? "" : String(u.maxBase));
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const unit = item.row.baseUom;
  const expensed = item.row.trackMode === "expensed";
  const b = Number(below);
  const m = Number(upTo);
  const valid = below !== "" && upTo !== "" && Number.isInteger(b) && Number.isInteger(m) && b >= 0 && m > b;
  return (
    <section data-testid="stock-usual">
      <h3 className="sh">{t("stores.stock.drawer.usualIn", { store: storeName })}</h3>
      {expensed ? <p className="dim">{t("stores.stock.drawer.expensedNoUsual")}</p>
        : canSet && storeId !== null ? (
          <>
            <div className="two">
              <label>{`${t("stores.stock.drawer.orderBelow")} · ${unit}`}
                <input inputMode="numeric" data-testid="usual-below" value={below} onChange={(e) => { setBelow(e.target.value.replace(/\D/g, "")); setSaid(null); }} />
              </label>
              <label>{`${t("stores.stock.drawer.fillUpTo")} · ${unit}`}
                <input inputMode="numeric" data-testid="usual-upto" value={upTo} onChange={(e) => { setUpTo(e.target.value.replace(/\D/g, "")); setSaid(null); }} />
              </label>
            </div>
            {below !== "" && upTo !== "" && !valid && <p className="err" role="alert">{t("stores.stock.drawer.usualBad")}</p>}
            {said !== null && <p className={said.ok ? "ok" : "err"} role={said.ok ? "status" : "alert"}>{said.text}</p>}
            <SubmitButton plain className="save" data-testid="usual-save" disabled={!valid}
              onClick={async () => {
                try {
                  // The board asks two numbers; the floor under "order when below" is kept, never raised above it.
                  await setPar({ shelfId: storeId, itemId: item.row.itemId, minBase: Math.min(u?.minBase ?? 0, b), reorderBase: b, maxBase: m });
                  setSaid({ ok: true, text: t("stores.stock.drawer.saved") });
                  onSaved();
                } catch (e) {
                  setSaid({ ok: false, text: t(`stores.err.${storesErrorCode(e) ?? "failed"}`, { defaultValue: t("stores.shelf.failed") }) });
                }
              }}>
              {t("stores.stock.drawer.save")}
            </SubmitButton>
          </>
        ) : u === null ? <p className="dim">{t("stores.stock.drawer.noUsual")}</p> : (
          <div className="two">
            <label>{t("stores.stock.drawer.orderBelow")}<span className="val">{`${String(u.reorderBase)} ${unit}`}</span></label>
            <label>{t("stores.stock.drawer.fillUpTo")}<span className="val">{`${String(u.maxBase)} ${unit}`}</span></label>
          </div>
        )}
    </section>
  );
}
