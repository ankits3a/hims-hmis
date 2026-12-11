import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PaperScreen } from "../components/paper-screen";
import { StoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresGuideFrame, StoresHelp, StoresTitleRow } from "../components/stores/stores-guide";
import { SubmitButton } from "../components/submit-button";
import { useAuth } from "../lib/auth";
import { fetchOfficeItems } from "../lib/item-merge-api";
import {
  getShelf, getStock, listAllShelves, listCategories, listItems, listRequests, listStores, overBookCards, pickers, setPar,
} from "../lib/stores-api";
import { STORES_MASTERS } from "../lib/stores-links";
import { ParSuggestionsList } from "./stores-par";
import {
  AskDrawer, GroupDrawer, ItemDrawer, NewGroupDrawer, NewItemDrawer, NewShelfDrawer, NewStoreDrawer, ShelfDrawer, StoreDrawer, askedWhen, errorWords,
  keeperWords,
} from "./stores-setup-drawers";
import {
  GOLD_CHIPS, ITEM_CHIPS, SETUP_TABS, groupTree, inItemChip, isSetupTab, itemMatches, levelsOf, lineFrom, lineState, owesUsual, usualCell,
} from "./stores-setup-model";
import { SearchIcon, useSlashFocus } from "./stores-today";
import type { StoresScreenId } from "../components/stores/stores-guide-data";
import type { ItemChip, Levels, SetupTab, UsualLine, UsualMap } from "./stores-setup-model";
import type { WireItemRequest, WireStoresItem } from "@hmis/contracts";
import "./stores-work.css";
import "./admin-users.css";
import "./stores-setup.css";

/**
 * #1154 (phase 2, slice R8) — SETUP, the board's Setup artboard 1:1 in the house frame, in the Users screen's pattern.
 *
 * Title "Setup" with the item count, "Add items in bulk" and "+ New item"; one tab strip — Items · Item groups · Stores ·
 * Department shelves · Usual stock · New item asks — each with its count. Every tab is the same shape: search first, a
 * compact list, one drawer per record holding its actions, and a "+ New" drawer; no form sits above a table any more.
 *
 * Items: chips with live counts (All · No usual stock · Possible duplicates · Counted stock · Used straight away ·
 * Durable). "No usual stock" is a counted-stock item with no usual stock at the central store (the stock read, as Stock
 * reads it); "Possible duplicates" is the merge agent's own pairs (`materials.items.merge`), so it leads to Merge.
 * "+ New item" fills the group, unit, way of keeping, type and code from the name typed (the bulk reader's matcher) and
 * says when the name looks like an item already in the list. Usual stock is ONE editable table per shelf or store, saved
 * together (the audit's "one shelf and item at a time"); its Suggestions view is the planner's (`/stores/par` still works).
 *
 * Every write is an intent that already existed, under its own permission and audit act. `?tab=` keeps R1's keys
 * (`categories`, `items`, `stores`, `shelves`, `par`, `requests`); `?q=` (an F8 item hit) opens Items filtered to it.
 */
const HELP: Record<SetupTab, StoresScreenId> = {
  items: "setup", categories: "setupGroups", stores: "setupStores", shelves: "setupShelves", par: "setupUsual", requests: "setupAsks",
};

type Open =
  | { kind: "item"; id: string } | { kind: "newItem"; ask: WireItemRequest | null }
  | { kind: "group"; id: string } | { kind: "newGroup" }
  | { kind: "store"; id: string } | { kind: "newStore" }
  | { kind: "shelf"; id: string } | { kind: "newShelf" }
  | { kind: "ask"; id: string };

export function StoresSetup(): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  if (!can(STORES_MASTERS)) {
    return (
      <PaperScreen testId="stores-setup" style={{ padding: "22px clamp(16px, 2vw, 24px) 0", gap: 14, maxWidth: "100%", boxSizing: "border-box", overflowX: "clip" }}>
        <StoresGuideFrame>
          <StoresTitleRow screen="setup"><h1 style={{ margin: 0, fontSize: 26 }}>{t("stores.desk.setupTitle")}</h1></StoresTitleRow>
          <p data-testid="stores-desk-denied" style={{ margin: 0 }}>{t("stores.desk.noPermission")}</p>
        </StoresGuideFrame>
        <StoresDock />
      </PaperScreen>
    );
  }
  return <Setup />;
}

function Setup(): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const search = useSearch({ strict: false }) as { tab?: string; q?: string };
  const [tab, setTab] = useState<SetupTab>(isSetupTab(search.tab) ? search.tab : "items");
  const [open, setOpen] = useState<Open | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [place, setPlace] = useState<string | null>(null);
  const mayMerge = can("materials.items.merge");

  const items = useQuery({ queryKey: ["stores", "items"], queryFn: listItems });
  const cats = useQuery({ queryKey: ["stores", "categories"], queryFn: listCategories });
  const stores = useQuery({ queryKey: ["stores", "stores"], queryFn: listStores });
  const shelves = useQuery({ queryKey: ["stores", "shelves"], queryFn: listAllShelves });
  const asks = useQuery({ queryKey: ["stores", "requests"], queryFn: listRequests });
  // The central store's usual stock, as Stock reads it; refused or failed, the column and its chip are left out.
  const stock = useQuery({ queryKey: ["stores", "stock", ""], queryFn: () => getStock(), retry: false });
  const office = useQuery({ queryKey: ["stores", "setup", "office-items"], queryFn: fetchOfficeItems, enabled: mayMerge, retry: false });

  const all = useMemo(() => items.data?.items ?? [], [items.data]);
  const usual: UsualMap = useMemo(() => {
    if (stock.data === undefined) return null;
    return new Map(stock.data.items.filter((r) => r.usual !== null).map((r) => [r.itemId, r.usual!] as const));
  }, [stock.data]);
  // The merge agent's "same name, same class and unit" pairs, kept to Stores items: id → the item it looks like.
  const dupOf = useMemo(() => {
    const ids = new Set(all.map((i) => i.id));
    const out = new Map<string, string>();
    for (const d of office.data?.duplicates ?? []) {
      if (!ids.has(d.survivor.id) || !ids.has(d.merged.id)) continue;
      if (!out.has(d.merged.id)) out.set(d.merged.id, d.survivor.id);
      if (!out.has(d.survivor.id)) out.set(d.survivor.id, d.merged.id);
    }
    return out;
  }, [office.data, all]);
  const openAsks = (asks.data?.requests ?? []).filter((r) => r.status === "open");

  const counts: Record<SetupTab, number | null> = {
    items: items.data === undefined ? null : all.length,
    categories: cats.data?.categories.length ?? null,
    stores: stores.data?.stores.length ?? null,
    shelves: shelves.data?.shelves.length ?? null,
    par: usual === null ? null : usual.size,
    requests: asks.data === undefined ? null : openAsks.length,
  };
  const done = useCallback((text: string, keys: string[][]): void => {
    setSaid(text);
    for (const k of keys) void qc.invalidateQueries({ queryKey: k });
  }, [qc]);
  const close = useCallback((): void => setOpen(null), []);
  // A phone shows three tabs at a time: the open one is scrolled into the strip (only the strip moves, never the page).
  const onTab = useCallback((el: HTMLButtonElement | null): void => {
    const strip = el?.parentElement;
    if (el === null || strip === null || strip === undefined || strip.scrollWidth <= strip.clientWidth) return;
    const r = el.getBoundingClientRect();
    const box = strip.getBoundingClientRect();
    if (r.left < box.left || r.right > box.right) strip.scrollLeft += r.left - box.left - 16;
  }, []);
  const pickTab = (k: SetupTab): void => { setTab(k); setOpen(null); setSaid(null); if (k !== "items") setGroupFilter(null); };

  const pick = useQuery({ queryKey: ["stores", "pickers"], queryFn: pickers, enabled: open?.kind === "newShelf" });
  const cards = useQuery({ queryKey: ["stores", "cards"], queryFn: overBookCards });
  // An F8 item hit while Setup is open (`?tab=items&q=<code>`) moves to Items, filtered to it.
  useEffect(() => { if (isSetupTab(search.tab)) setTab(search.tab); else if (search.q !== undefined) setTab("items"); }, [search.tab, search.q]);

  const drawer = ((): React.ReactElement | null => {
    if (open === null) return null;
    const catList = cats.data?.categories ?? [];
    switch (open.kind) {
      case "item": {
        const it = all.find((x) => x.id === open.id);
        if (it === undefined) return null;
        return (
          <ItemDrawer key={it.id} item={it} cats={catList} items={all} may={{ manage: can("materials.items.manage"), merge: mayMerge }}
            stockStores={stock.data === undefined ? null : stock.data.stores.map((s) => ({ id: s.id, name: s.name }))}
            office={office.data} dupOf={dupOf.get(it.id) ?? null} onClose={close} onOpenItem={(id) => setOpen({ kind: "item", id })}
            onSaved={(text) => done(text, [["stores", "items"], ["stores", "stock"], ["stores", "setup", "office-items"]])} />
        );
      }
      case "newItem":
        return (
          <NewItemDrawer key={open.ask?.id ?? "new"} cats={catList} items={all} ask={open.ask} onClose={close}
            onOpenItem={(id) => { setTab("items"); setOpen({ kind: "item", id }); }}
            onCreated={(id, text) => { done(text, [["stores", "items"], ["stores", "requests"]]); setOpen(open.ask === null ? { kind: "item", id } : null); }} />
        );
      case "group": {
        const c = catList.find((x) => x.id === open.id);
        if (c === undefined) return null;
        const kids = new Set([c.id, ...catList.filter((x) => x.parentId === c.id).map((x) => x.id)]);
        return (
          <GroupDrawer cat={c} cats={catList} count={all.filter((i) => i.categoryId !== null && kids.has(i.categoryId)).length} onClose={close}
            onShowItems={() => { setGroupFilter(c.id); setTab("items"); setOpen(null); }} />
        );
      }
      case "newGroup":
        return <NewGroupDrawer cats={catList} onClose={close} onCreated={(text) => { done(text, [["stores", "categories"]]); setOpen(null); }} />;
      case "store": {
        const s = stores.data?.stores.find((x) => x.id === open.id);
        return s === undefined ? null : <StoreDrawer store={s} stores={stores.data?.stores ?? []} onClose={close} />;
      }
      case "newStore":
        return <NewStoreDrawer onClose={close} onCreated={(text) => { done(text, [["stores", "stores"], ["stores", "stock"]]); setOpen(null); }} />;
      case "shelf": {
        const s = shelves.data?.shelves.find((x) => x.id === open.id);
        return s === undefined ? null : (
          <ShelfDrawer shelf={s} stores={stores.data?.stores ?? []} cards={cards.data?.cards ?? []} onClose={close}
            onUsual={() => { setPlace(s.id); setTab("par"); setOpen(null); }} />
        );
      }
      case "newShelf":
        return <NewShelfDrawer pick={pick.data} stores={stores.data?.stores ?? []} onClose={close} onCreated={(text) => { done(text, [["stores", "shelves"]]); setOpen(null); }} />;
      case "ask": {
        const a = openAsks.find((x) => x.id === open.id);
        return a === undefined ? null : (
          <AskDrawer ask={a} items={all} onClose={close} onCreate={() => setOpen({ kind: "newItem", ask: a })}
            onDone={(text) => { done(text, [["stores", "requests"]]); setOpen(null); }} />
        );
      }
    }
  })();
  return (
    <PaperScreen testId="stores-setup" style={{ padding: "22px clamp(16px, 2vw, 24px) 0", gap: 14, maxWidth: "100%", boxSizing: "border-box", overflowX: "clip" }}>
      <StoresGuideFrame>
        <div className="stw wide">
          <div className="stw-head">
            <div className="stw-title inline">
              <h1>{t("stores.desk.setupTitle")}</h1>
              {items.data !== undefined && <span data-testid="setup-count">{t("stores.stock.count", { count: all.length })}</span>}
            </div>
            <span className="grow" />
            {/* #1164: photos of the register or bills, or any sheet, read by the agent and checked line by line. */}
            <Link to="/stores/bulk" className="stw-btn" data-testid="stores-bulk-link" data-tour="setup-bulk">{t("stores.bulk.title")}</Link>
            <button type="button" className="stw-btn pri" data-testid="setup-new-item-open" data-tour="setup-new" onClick={() => { setSaid(null); setOpen({ kind: "newItem", ask: null }); }}>
              {`+ ${t("stores.stock.newItem")}`}
            </button>
            <StoresHelp screen={HELP[tab]} />
          </div>

          <div className="sst-tabs" role="tablist" aria-label={t("stores.setup.tabs")} data-tour="setup-tabs">
            {SETUP_TABS.map((k) => (
              <button key={k} type="button" role="tab" className="sst-tab" aria-selected={tab === k} data-testid={`setup-tab-${k}`} onClick={() => pickTab(k)}
                ref={tab === k ? onTab : undefined}>
                {t(`stores.setup.tab.${k}`)}
                {counts[k] !== null && <b className={k === "requests" && (counts[k] ?? 0) > 0 ? "gd" : undefined}>{counts[k]}</b>}
              </button>
            ))}
          </div>

          {said !== null && <p className="sst-said" role="status" data-testid="setup-said">{said}</p>}

          {tab === "items" && (
            <ItemsTab key={search.q ?? ""} items={all} loaded={items.data !== undefined} failed={items.isError} usual={usual} dupOf={dupOf} mayDupes={mayMerge && office.data !== undefined}
              initialQuery={search.q ?? ""} group={groupFilter === null ? null : cats.data?.categories.find((c) => c.id === groupFilter) ?? null}
              onClearGroup={() => setGroupFilter(null)} openId={open?.kind === "item" ? open.id : null} onOpen={(id) => { setSaid(null); setOpen({ kind: "item", id }); }} />
          )}
          {tab === "categories" && (
            <GroupsTab cats={cats.data?.categories} items={all} openId={open?.kind === "group" ? open.id : null}
              onOpen={(id) => setOpen({ kind: "group", id })} onNew={() => setOpen({ kind: "newGroup" })} />
          )}
          {tab === "stores" && (
            <StoresList stores={stores.data?.stores} openId={open?.kind === "store" ? open.id : null}
              onOpen={(id) => setOpen({ kind: "store", id })} onNew={() => setOpen({ kind: "newStore" })} />
          )}
          {tab === "shelves" && (
            <ShelvesTab shelves={shelves.data?.shelves} stores={stores.data?.stores ?? []} cards={cards.data?.cards ?? []} openId={open?.kind === "shelf" ? open.id : null}
              onOpen={(id) => setOpen({ kind: "shelf", id })} onNew={() => setOpen({ kind: "newShelf" })} />
          )}
          {tab === "par" && (
            <UsualTab items={all} stores={stock.data?.stores ?? (stores.data?.stores ?? []).map((s) => ({ id: s.id, code: s.code, name: s.name, kind: s.kind }))}
              shelves={shelves.data?.shelves ?? []} place={place} setPlace={setPlace} onSaved={(text) => done(text, [["stores", "stock"], ["stores", "setup", "usual"]])} />
          )}
          {tab === "requests" && (
            <AsksTab asks={asks.data === undefined ? undefined : openAsks} openId={open?.kind === "ask" ? open.id : null}
              onOpen={(id) => setOpen({ kind: "ask", id })} />
          )}
        </div>
      </StoresGuideFrame>
      {drawer}
      <StoresDock />
    </PaperScreen>
  );
}

/* ═══════════════════════════════ the shared list parts ═══════════════════════════════ */

function Find({ value, onChange, label, placeholder, testId, children }: {
  value: string; onChange: (v: string) => void; label: string; placeholder: string; testId: string; children?: React.ReactNode;
}): React.ReactElement {
  const ref = useRef<HTMLInputElement>(null);
  useSlashFocus(ref);
  return (
    <div className="sst-find">
      <label className="stw-search">
        <span className="sr-only">{label}</span>
        <SearchIcon />
        <input ref={ref} className="stw-bare" type="search" autoComplete="off" data-testid={testId} aria-label={label} placeholder={placeholder} value={value}
          onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && value !== "") { e.stopPropagation(); onChange(""); } }} />
        <span className="kb" aria-hidden="true">/</span>
      </label>
      {children}
    </div>
  );
}

function ListBox({ head, testId, tour, foot, children }: { head: React.ReactNode; testId: string; tour?: string; foot?: React.ReactNode; children: React.ReactNode }): React.ReactElement {
  return (
    <section className="stw-list solo" data-tour={tour}>
      {head}
      <div className="stw-rows" data-testid={testId}>{children}</div>
      {foot !== undefined && <div className="stw-foot">{foot}</div>}
    </section>
  );
}

/* ═══════════════════════════════ Items ═══════════════════════════════ */

function ItemsTab({ items, loaded, failed, usual, dupOf, mayDupes, initialQuery, group, onClearGroup, openId, onOpen }: {
  items: readonly WireStoresItem[]; loaded: boolean; failed: boolean; usual: UsualMap; dupOf: ReadonlyMap<string, string>; mayDupes: boolean;
  initialQuery: string; group: { id: string; name: string } | null; onClearGroup: () => void;
  openId: string | null; onOpen: (id: string) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [query, setQuery] = useState(initialQuery);
  const [chip, setChip] = useState<ItemChip>("all");
  const dupes = useMemo(() => new Set(dupOf.keys()), [dupOf]);
  const found = items.filter((i) => itemMatches(i, query) && (group === null || i.categoryId === group.id));
  // A chip whose figure has no source (no stock read; no merge read) is left out rather than shown as 0.
  const chips = ITEM_CHIPS.filter((c) => (c !== "noUsual" || usual !== null) && (c !== "dupes" || mayDupes));
  const counts = Object.fromEntries(chips.map((c) => [c, found.filter((i) => inItemChip(c, i, usual, dupes)).length])) as Record<ItemChip, number>;
  const shown = found.filter((i) => inItemChip(chip, i, usual, dupes)).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  return (
    <>
      <Find value={query} onChange={setQuery} label={t("stores.desk.findItem")} placeholder={t("stores.setup.items.search")} testId="stores-items-find">
        {group !== null && (
          <button type="button" className="stw-chip" aria-pressed="true" data-testid="setup-group-filter" onClick={onClearGroup}>{`${group.name} ×`}</button>
        )}
      </Find>
      <div className="stw-chips" role="group" aria-label={t("stores.setup.items.chips")}>
        {chips.map((c) => (
          <button key={c} type="button" className={GOLD_CHIPS.has(c) && counts[c] > 0 ? "stw-chip warn" : "stw-chip"} aria-pressed={chip === c}
            data-testid={`setup-chip-${c}`} onClick={() => setChip(c)}>
            {t(`stores.setup.chip.${c}`)}<b>{counts[c]}</b>
          </button>
        ))}
      </div>
      <ListBox testId="setup-item-rows" tour="setup-list"
        head={<div className="stw-grid sst-items stw-colhead"><span>{t("stores.setup.col.item")}</span><span>{t("stores.setup.col.group")}</span><span>{t("stores.setup.col.kept")}</span><span>{t("stores.setup.col.usual")}</span></div>}
        foot={loaded && items.length > 0 ? t("stores.stock.shown", { n: shown.length, total: items.length }) : undefined}>
        {failed ? <p className="stw-empty" role="alert">{t("stores.setup.failed")}</p>
          : !loaded ? <p className="stw-empty">{t("app.loading")}</p>
          : items.length === 0 ? (
            <StoresEmpty text={t("stores.setup.items.empty")} hint={t("stores.desk.empty.items")}
              action={<Link to="/stores/bulk" className="gd-empty-act">{t("stores.bulk.title")}</Link>} />
          )
          : shown.length === 0 ? (
            <StoresEmpty text={t("stores.stock.noMatch")}
              action={<button type="button" className="gd-empty-act" onClick={() => { setQuery(""); setChip("all"); onClearGroup(); }}>{t("stores.stock.showAll")}</button>} />
          )
          : shown.map((i) => (
            <button key={i.id} type="button" data-testid={`setup-item-${i.code}`} onClick={() => onOpen(i.id)}
              className={["stw-grid sst-items stw-row sst-row", dupes.has(i.id) ? "dup" : "", openId === i.id ? "open" : "", i.active ? "" : "off"].filter((x) => x !== "").join(" ")}>
              <span className="stw-what"><b>{i.name}</b><span>{[i.code, i.baseUom, i.active ? null : t("stores.setup.item.notInUse")].filter((x) => x !== null).join(" · ")}</span></span>
              <span className="sst-cell">{i.categoryName ?? "—"}</span>
              <span><span className="stw-pill">{t(`stores.stock.track.${i.trackMode}`)}</span></span>
              <span className="sst-mono" data-testid={`setup-usual-${i.code}`}>{usualCell(i, usual)}</span>
            </button>
          ))}
      </ListBox>
    </>
  );
}

/* ═══════════════════════════════ Item groups ═══════════════════════════════ */

function GroupsTab({ cats, items, openId, onOpen, onNew }: {
  cats: { id: string; code: string; name: string; nameHi: string | null; parentId: string | null; active: boolean }[] | undefined;
  items: readonly WireStoresItem[]; openId: string | null; onOpen: (id: string) => void; onNew: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const tree = groupTree(cats ?? []).filter(({ cat }) => q === "" || cat.name.toLowerCase().includes(q) || cat.code.toLowerCase().includes(q) || (cat.nameHi ?? "").includes(query.trim()));
  const per = new Map<string, number>();
  for (const i of items) if (i.categoryId !== null) per.set(i.categoryId, (per.get(i.categoryId) ?? 0) + 1);
  return (
    <>
      <Find value={query} onChange={setQuery} label={t("stores.setup.groups.searchLabel")} placeholder={t("stores.setup.groups.search")} testId="setup-groups-find">
        <button type="button" className="stw-btn" data-testid="setup-new-group-open" onClick={onNew}>{`+ ${t("stores.setup.groups.new")}`}</button>
      </Find>
      <ListBox testId="setup-group-rows"
        head={<div className="stw-grid sst-groups stw-colhead"><span>{t("stores.setup.col.group")}</span><span>{t("stores.setup.col.nameHi")}</span><span>{t("stores.setup.col.items")}</span><span>{t("stores.setup.col.parent")}</span></div>}
        foot={cats !== undefined && cats.length > 0 ? t("stores.stock.shown", { n: tree.length, total: cats.length }) : undefined}>
        {cats === undefined ? <p className="stw-empty">{t("app.loading")}</p>
          : cats.length === 0 ? <StoresEmpty text={t("stores.desk.nothingYet")} hint={t("stores.setup.groups.empty")} action={<button type="button" className="gd-empty-act" onClick={onNew}>{t("stores.setup.groups.new")}</button>} />
          : tree.map(({ cat, child }) => (
            <button key={cat.id} type="button" data-testid={`setup-group-${cat.code}`} onClick={() => onOpen(cat.id)}
              className={["stw-grid sst-groups stw-row sst-row", openId === cat.id ? "open" : ""].join(" ")}>
              <span className={child ? "stw-what sst-child" : "stw-what"}><b>{cat.name}</b><span>{cat.code}</span></span>
              <span className="sst-cell dim">{cat.nameHi ?? ""}</span>
              <span className="sst-mono">{t("stores.stock.count", { count: per.get(cat.id) ?? 0 })}</span>
              <span className="sst-cell dim">{cat.parentId === null ? t("stores.setup.f.topLevel") : (cats ?? []).find((c) => c.id === cat.parentId)?.name ?? "—"}</span>
            </button>
          ))}
      </ListBox>
    </>
  );
}

/* ═══════════════════════════════ Stores ═══════════════════════════════ */

function StoresList({ stores, openId, onOpen, onNew }: {
  stores: { id: string; code: string; name: string; kind: "central" | "sub" | "night" | "shelf"; suppliedBy: string | null; custodianRoles: string[] }[] | undefined;
  openId: string | null; onOpen: (id: string) => void; onNew: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const rows = (stores ?? []).filter((s) => q === "" || s.name.toLowerCase().includes(q) || s.code.toLowerCase().includes(q));
  return (
    <>
      <Find value={query} onChange={setQuery} label={t("stores.setup.stores.searchLabel")} placeholder={t("stores.setup.stores.search")} testId="setup-stores-find">
        <button type="button" className="stw-btn" data-testid="setup-new-store-open" onClick={onNew}>{`+ ${t("stores.setup.stores.new")}`}</button>
      </Find>
      <ListBox testId="setup-store-rows"
        head={<div className="stw-grid sst-stores stw-colhead"><span>{t("stores.setup.col.store")}</span><span>{t("stores.setup.col.keepers")}</span><span>{t("stores.setup.col.kind")}</span><span>{t("stores.setup.col.suppliedBy")}</span></div>}>
        {stores === undefined ? <p className="stw-empty">{t("app.loading")}</p>
          : stores.length === 0 ? <StoresEmpty text={t("stores.desk.nothingYet")} hint={t("stores.desk.empty.stores")} action={<button type="button" className="gd-empty-act" onClick={onNew}>{t("stores.setup.stores.new")}</button>} />
          : rows.map((s) => (
            <button key={s.id} type="button" data-testid={`setup-store-${s.code}`} onClick={() => onOpen(s.id)}
              className={["stw-grid sst-stores stw-row sst-row", openId === s.id ? "open" : ""].join(" ")}>
              <span className="stw-what"><b>{s.name}</b><span>{s.code}</span></span>
              <span className="sst-cell">{keeperWords(t, s.custodianRoles)}</span>
              <span><span className={s.kind === "central" ? "stw-pill gr" : "stw-pill"}>{t(`stores.desk.kind.${s.kind}`)}</span></span>
              <span className="sst-cell dim">{s.suppliedBy === null ? "—" : (stores ?? []).find((x) => x.id === s.suppliedBy)?.name ?? "—"}</span>
            </button>
          ))}
      </ListBox>
    </>
  );
}

/* ═══════════════════════════════ Department shelves ═══════════════════════════════ */

function ShelvesTab({ shelves, stores, cards, openId, onOpen, onNew }: {
  shelves: { id: string; code: string; name: string; departmentName: string | null; floorName: string | null; suppliedBy: string | null }[] | undefined;
  stores: readonly { id: string; name: string }[]; cards: readonly { shelfId: string }[];
  openId: string | null; onOpen: (id: string) => void; onNew: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [onlyOver, setOnlyOver] = useState(false);
  const q = query.trim().toLowerCase();
  const over = new Set(cards.map((c) => c.shelfId));
  const found = (shelves ?? []).filter((s) => q === "" || (s.departmentName ?? "").toLowerCase().includes(q) || s.code.toLowerCase().includes(q) || (s.floorName ?? "").toLowerCase().includes(q));
  const rows = found.filter((s) => !onlyOver || over.has(s.id));
  const from = (id: string | null): string => (id === null ? "—" : stores.find((s) => s.id === id)?.name ?? "—");
  return (
    <>
      <Find value={query} onChange={setQuery} label={t("stores.setup.shelves.searchLabel")} placeholder={t("stores.setup.shelves.search")} testId="setup-shelves-find">
        <button type="button" className="stw-btn" data-testid="setup-new-shelf-open" onClick={onNew}>{`+ ${t("stores.setup.shelves.new")}`}</button>
      </Find>
      {(shelves ?? []).length > 0 && (
        <div className="stw-chips" role="group" aria-label={t("stores.setup.shelves.chips")}>
          <button type="button" className="stw-chip" aria-pressed={!onlyOver} onClick={() => setOnlyOver(false)}>{t("stores.setup.chip.all")}<b>{found.length}</b></button>
          <button type="button" className={found.some((s) => over.has(s.id)) ? "stw-chip warn" : "stw-chip"} aria-pressed={onlyOver} data-testid="setup-chip-overBook" onClick={() => setOnlyOver(true)}>
            {t("stores.desk.overBook")}<b>{found.filter((s) => over.has(s.id)).length}</b>
          </button>
        </div>
      )}
      <ListBox testId="setup-shelf-rows"
        head={<div className="stw-grid sst-shelves stw-colhead"><span>{t("stores.setup.col.department")}</span><span>{t("stores.setup.col.floor")}</span><span>{t("stores.setup.col.check")}</span><span>{t("stores.setup.col.suppliedBy")}</span></div>}>
        {shelves === undefined ? <p className="stw-empty">{t("app.loading")}</p>
          : shelves.length === 0 ? <StoresEmpty text={t("stores.desk.nothingYet")} hint={t("stores.desk.empty.shelves")} action={<button type="button" className="gd-empty-act" onClick={onNew}>{t("stores.setup.shelves.new")}</button>} />
          : rows.map((s) => (
            <button key={s.id} type="button" data-testid={`setup-shelf-${s.code}`} onClick={() => onOpen(s.id)}
              className={["stw-grid sst-shelves stw-row sst-row", over.has(s.id) ? "dup" : "", openId === s.id ? "open" : ""].filter((x) => x !== "").join(" ")}>
              <span className="stw-what"><b>{s.departmentName ?? s.name}</b><span>{s.code}</span></span>
              <span className="sst-cell">{s.floorName ?? "—"}</span>
              <span>{over.has(s.id) ? <span className="stw-pill gd">{t("stores.desk.overBook")}</span> : ""}</span>
              <span className="sst-cell dim">{from(s.suppliedBy)}</span>
            </button>
          ))}
      </ListBox>
    </>
  );
}

/* ═══════════════════════════════ Usual stock: one table per shelf ═══════════════════════════════ */

function UsualTab({ items, stores, shelves, place, setPlace, onSaved }: {
  items: readonly WireStoresItem[];
  stores: readonly { id: string; code: string; name: string; kind: string }[];
  shelves: readonly { id: string; code: string; departmentName: string | null; floorName: string | null }[];
  place: string | null; setPlace: (id: string) => void; onSaved: (said: string) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [view, setView] = useState<"table" | "suggestions">("table");
  const here = place ?? stores.find((s) => s.kind === "central")?.id ?? stores[0]?.id ?? shelves[0]?.id ?? null;
  const isShelf = here !== null && shelves.some((s) => s.id === here);
  return (
    <>
      <div className="sst-find">
        {/* The planner's suggestions cover every shelf at once, so the picker steps away while they show. */}
        {view === "suggestions" ? <span style={{ flex: "1 1 320px" }} /> : (
        <label className="field" style={{ flex: "1 1 320px", minWidth: 0, display: "flex", flexDirection: "column", gap: 4, fontSize: 13, fontWeight: 600 }}>
          {t("stores.setup.usual.where")}
          <select className="in" data-testid="setup-usual-place" value={here ?? ""} onChange={(e) => { setPlace(e.target.value); setView("table"); }}>
            {stores.length > 0 && (
              <optgroup label={t("stores.setup.tab.stores")}>
                {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </optgroup>
            )}
            {shelves.length > 0 && (
              <optgroup label={t("stores.setup.tab.shelves")}>
                {shelves.map((s) => <option key={s.id} value={s.id}>{[s.departmentName ?? s.code, s.floorName].filter((x) => x !== null && x !== "").join(" · ")}</option>)}
              </optgroup>
            )}
          </select>
        </label>
        )}
        <div className="sst-seg" role="group" aria-label={t("stores.setup.usual.view")} style={{ alignSelf: "flex-end" }}>
          <button type="button" className="sst-seg-b" aria-pressed={view === "table"} data-testid="setup-usual-table" onClick={() => setView("table")}>{t("stores.setup.tab.par")}</button>
          <button type="button" className="sst-seg-b" aria-pressed={view === "suggestions"} data-testid="setup-usual-suggestions" onClick={() => setView("suggestions")}>{t("stores.setup.usual.suggestions")}</button>
        </div>
      </div>
      {view === "suggestions" ? (
        <div className="sst-sugg" data-testid="setup-suggestions"><ParSuggestionsList /></div>
      ) : here === null ? (
        <StoresEmpty text={t("stores.desk.nothingYet")} hint={t("stores.setup.usual.noPlace")} />
      ) : (
        <UsualTable key={here} placeId={here} isShelf={isShelf} items={items} onSaved={onSaved} />
      )}
    </>
  );
}

function UsualTable({ placeId, isShelf, items, onSaved }: { placeId: string; isShelf: boolean; items: readonly WireStoresItem[]; onSaved: (said: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const read = useQuery({
    queryKey: ["stores", "setup", "usual", placeId],
    queryFn: async (): Promise<{ itemId: string; code: string; name: string; unit: string; was: Levels }[]> => {
      if (isShelf) {
        const v = await getShelf(placeId);
        return v.items.filter((i) => i.par !== null).map((i) => ({ itemId: i.itemId, code: i.code, name: i.name, unit: i.baseUom, was: i.par! }));
      }
      const v = await getStock(placeId);
      return v.items.filter((r) => r.usual !== null).map((r) => ({ itemId: r.itemId, code: r.code, name: r.name, unit: r.baseUom, was: r.usual! }));
    },
    retry: false,
  });
  // The person's edits over the server's lines, by item; an added item is a line with nothing before it.
  const [edits, setEdits] = useState<Record<string, UsualLine>>({});
  const [added, setAdded] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const base = read.data ?? [];
  const lines: UsualLine[] = [
    ...base.map((b) => edits[b.itemId] ?? lineFrom(b, b.was)),
    ...added.filter((id) => !base.some((b) => b.itemId === id)).map((id) => {
      const it = items.find((x) => x.id === id);
      return edits[id] ?? lineFrom({ itemId: id, code: it?.code ?? "", name: it?.name ?? id, unit: it?.baseUom ?? "" }, null);
    }),
  ];
  const q = query.trim().toLowerCase();
  const shown = lines.filter((l) => q === "" || l.name.toLowerCase().includes(q) || l.code.toLowerCase().includes(q));
  const states = new Map(lines.map((l) => [l.itemId, lineState(l)] as const));
  const changed = lines.filter((l) => states.get(l.itemId) === "changed");
  const bad = lines.filter((l) => states.get(l.itemId) === "bad" && (l.was !== null || l.min + l.reorder + l.max !== ""));
  const offer = items.filter((i) => i.active && i.trackMode !== "expensed" && !lines.some((l) => l.itemId === i.id)).sort((a, b) => Number(owesUsual(b)) - Number(owesUsual(a)) || a.name.localeCompare(b.name));
  const edit = (l: UsualLine, k: "min" | "reorder" | "max", v: string): void => setEdits((e) => ({ ...e, [l.itemId]: { ...l, [k]: v.replace(/\D/g, "") } }));

  const save = async (): Promise<void> => {
    const failed: Record<string, string> = {};
    let n = 0;
    for (const l of changed) {
      const lv = levelsOf(l);
      if (lv === null) continue;
      try { await setPar({ shelfId: placeId, itemId: l.itemId, ...lv }); n += 1; } catch (e) { failed[l.itemId] = errorWords(t, e); }
    }
    setErrors(failed);
    await read.refetch();
    // Saved lines drop their edit; a refused line keeps what was typed, with the server's reason beside it.
    setEdits((e) => Object.fromEntries(Object.entries(e).filter(([id]) => failed[id] !== undefined)));
    setAdded((a) => a.filter((id) => failed[id] !== undefined));
    if (n > 0) onSaved(t("stores.setup.usual.saved", { count: n }));
  };

  return (
    <>
      <ListBox testId="setup-usual-rows" tour="setup-usual"
        head={(
          <>
            <div className="sst-add">
              <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                <label className="stw-search" style={{ minHeight: 40 }}>
                  <span className="sr-only">{t("stores.setup.usual.searchLabel")}</span>
                  <SearchIcon />
                  <input className="stw-bare" type="search" autoComplete="off" data-testid="setup-usual-find" aria-label={t("stores.setup.usual.searchLabel")}
                    placeholder={t("stores.setup.usual.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
                </label>
              </div>
              <select className="in" aria-label={t("stores.setup.usual.add")} data-testid="setup-usual-add" value="" onChange={(e) => { if (e.target.value !== "") setAdded((a) => [...a, e.target.value]); }}>
                <option value="">{`+ ${t("stores.setup.usual.add")}`}</option>
                {offer.map((i) => <option key={i.id} value={i.id}>{`${i.name} · ${i.code}`}</option>)}
              </select>
            </div>
            <div className="stw-grid sst-usual stw-colhead">
              <span>{t("stores.setup.col.item")}</span><span>{t("stores.setup.col.min")}</span><span>{t("stores.stock.drawer.orderBelow")}</span><span>{t("stores.stock.drawer.fillUpTo")}</span><span>{t("stores.setup.col.unit")}</span>
            </div>
          </>
        )}>
        {read.isError ? <p className="stw-empty" role="alert">{errorWords(t, read.error)}</p>
          : read.data === undefined ? <p className="stw-empty">{t("app.loading")}</p>
          : lines.length === 0 ? <StoresEmpty text={t("stores.setup.usual.empty")} hint={t("stores.setup.usual.emptyHint")} />
          : shown.map((l) => {
            const st = states.get(l.itemId);
            const err = errors[l.itemId];
            const show = st === "bad" && (l.was !== null || l.min + l.reorder + l.max !== "");
            return (
              <div key={l.itemId} className={["stw-grid sst-usual stw-row", st === "changed" ? "changed" : "", show || err !== undefined ? "bad" : ""].filter((x) => x !== "").join(" ")}
                data-testid={`setup-usual-${l.code}`}>
                <span className="stw-what"><b>{l.name}</b><span>{err ?? l.code}</span></span>
                {(["min", "reorder", "max"] as const).map((k) => (
                  <label key={k} style={{ minWidth: 0 }}>
                    <span className="lbl-ph">{k === "min" ? t("stores.setup.col.min") : k === "reorder" ? t("stores.stock.drawer.orderBelow") : t("stores.stock.drawer.fillUpTo")}</span>
                    <input className="in" inputMode="numeric" aria-label={`${l.name}: ${k === "min" ? t("stores.setup.col.min") : k === "reorder" ? t("stores.stock.drawer.orderBelow") : t("stores.stock.drawer.fillUpTo")}`}
                      value={l[k]} onChange={(e) => edit(l, k, e.target.value)} />
                  </label>
                ))}
                <span className="unit">{l.unit}</span>
              </div>
            );
          })}
      </ListBox>
      <div className="sst-savebar" data-testid="setup-usual-bar">
        <span className={bad.length > 0 ? "sst-said err" : "sst-note"} role={bad.length > 0 ? "alert" : undefined}>
          {bad.length > 0 ? t("stores.setup.usual.bad") : changed.length === 0 ? t("stores.setup.usual.none") : t("stores.setup.usual.changed", { count: changed.length })}
        </span>
        <span className="grow" />
        <button type="button" className="stw-btn" disabled={changed.length === 0 && added.length === 0} onClick={() => { setEdits({}); setAdded([]); setErrors({}); }}>{t("stores.setup.usual.undo")}</button>
        <SubmitButton plain type="button" className="stw-btn pri" data-testid="setup-usual-save" disabled={changed.length === 0 || bad.length > 0} onClick={save}>
          {changed.length === 0 ? t("stores.setup.usual.saveNone") : t("stores.setup.usual.save", { count: changed.length })}
        </SubmitButton>
      </div>
    </>
  );
}

/* ═══════════════════════════════ New item asks ═══════════════════════════════ */

function AsksTab({ asks, openId, onOpen }: { asks: WireItemRequest[] | undefined; openId: string | null; onOpen: (id: string) => void }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const rows = (asks ?? []).filter((a) => q === "" || a.name.toLowerCase().includes(q) || (a.departmentName ?? "").toLowerCase().includes(q) || (a.requestedByName ?? "").toLowerCase().includes(q));
  return (
    <>
      <Find value={query} onChange={setQuery} label={t("stores.setup.asks.searchLabel")} placeholder={t("stores.setup.asks.search")} testId="setup-asks-find" />
      <ListBox testId="setup-ask-rows"
        head={<div className="stw-grid sst-asks stw-colhead"><span>{t("stores.setup.col.asked")}</span><span>{t("stores.setup.col.who")}</span><span>{t("stores.setup.col.when")}</span><span>{t("stores.setup.col.similar")}</span></div>}>
        {asks === undefined ? <p className="stw-empty">{t("app.loading")}</p>
          : asks.length === 0 ? <StoresEmpty text={t("stores.setup.asks.empty")} hint={t("stores.desk.empty.requests")} />
          : rows.map((a) => (
            <button key={a.id} type="button" data-testid={`setup-ask-${a.id}`} onClick={() => onOpen(a.id)}
              className={["stw-grid sst-asks stw-row sst-row", openId === a.id ? "open" : ""].join(" ")}>
              <span className="stw-what sst-prose"><b>{a.name}</b><span>{a.note ?? ""}</span></span>
              <span className="sst-cell">{[a.requestedByName, a.departmentName].filter((x) => x !== null && x !== undefined && x !== "").join(" · ") || "—"}</span>
              <span className="sst-mono">{askedWhen(a.createdAt, i18n.language)}</span>
              <span className="sst-cell dim">{a.similar.length === 0 ? t("stores.setup.asks.noneLike") : t("stores.setup.asks.like", { name: a.similar[0]!.name })}</span>
            </button>
          ))}
      </ListBox>
    </>
  );
}
