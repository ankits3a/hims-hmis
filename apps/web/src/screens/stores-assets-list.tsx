import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { StoresEmpty, StoresHelp } from "../components/stores/stores-guide";
import { withStoresDock } from "../components/stores/stores-screen";
import { SubmitButton } from "../components/submit-button";
import { apiDownload } from "../lib/api";
import { useAuth } from "../lib/auth";
import { assetAdditions, assetById, assetRegister, assetRemovals, condemnations, startRound, verificationRounds } from "../lib/assets-api";
import { storesErrorCode } from "../lib/stores-api";
import { Passport } from "./stores-asset-passport";
import { AssetDeskTabs } from "./stores-assets-desk";
import { Notice, Offline, TagNo, assetDay, dueTone, istDay, money, signedOf, statusTone, useRefusal } from "./stores-assets-kit";
import type { Said, Tone } from "./stores-assets-kit";
import { SearchIcon, useSlashFocus } from "./stores-today";
import "../styles/paper-pine.css";
import "./desk-one/desk-one.css";
import "./stores-work.css";
import "./stores-assets.css";
import type { WireAssetLookup, WireAssetRegisterRow, WireCondemnation } from "@hmis/contracts";

/**
 * #1154 (phase 2, slice R9) — ASSETS, the board's Assets.dc.html: `/stores/assets`.
 *
 * The title with the tagged-unit count; "Start a verification round" and "+ Tag new units" (for whoever keeps the assets,
 * `stores.assets.manage`). Search first (tag, item, serial no., place; `/`), chips with live counts — All · Service due ·
 * Not seen in a round · Under repair · Scrap to sign (· Scrap to finish once the committee and the approvals agree) ·
 * Exports (only for `stores.assets.export`: never a chip that answers "No permission") — and one compact row per unit:
 * TAG · ITEM and its group · WHERE · WHO HAS IT · STATE. A row opens the asset passport in the side drawer
 * (`stores-asset-passport.tsx`), whose acts are S4's own. Exports takes the list's place (the month's additions and
 * removals, CSV for Tally). The old desk by tab (Register · Due · Verification · Condemnation · Exports, which spec
 * #1114's locked D20 reads as `StoresAssets`) is one quiet link at the foot of the list.
 */
type Chip = "all" | "due" | "missing" | "repair" | "scrap" | "finish" | "exports";
type View = "list" | "exports" | "desk";

const OPEN_SCRAP = new Set(["pending", "objected"]);

export function assetMatches(r: WireAssetRegisterRow, needle: string): boolean {
  if (needle === "") return true;
  return [r.tagNo, r.name, r.category, r.place, r.department ?? "", r.serial ?? ""].some((x) => x.toLowerCase().includes(needle));
}

function inChip(c: Chip, r: WireAssetRegisterRow, scrap: Map<string, WireCondemnation>): boolean {
  const s = scrap.get(r.unitId);
  switch (c) {
    case "all": return true;
    case "due": return r.next !== null && r.next.word !== "ok";
    case "missing": return r.status === "missing";
    case "repair": return r.status === "under_repair" || r.status === "out_repair";
    case "scrap": return s !== undefined && OPEN_SCRAP.has(s.status);
    case "finish": return s !== undefined && s.status === "approved";
    default: return false;
  }
}

/** The row's one state: an open scrap first, then Missing?, then what falls due, else the status word. */
export function rowState(t: TFunction, r: WireAssetRegisterRow, s: WireCondemnation | undefined): { text: string; tone: Tone } {
  if (s !== undefined && OPEN_SCRAP.has(s.status)) {
    const n = signedOf(s);
    return s.status === "objected" ? { text: t("stores.asset.state.objected"), tone: "rd" } : { text: t("stores.asset.state.scrapSigning", { n: n.n, of: n.of }), tone: "gd" };
  }
  if (s !== undefined && s.status === "approved") return { text: t("stores.asset.state.scrapApproved"), tone: "gd" };
  if (r.status === "missing") return { text: t("stores.asset.state.missing"), tone: "rd" };
  if ((r.status === "in_use" || r.status === "in_store") && r.next !== null && r.next.word !== "ok") {
    return { text: t(`stores.asset.due.${r.next.what}.${r.next.word === "overdue" ? "overdue" : "soon"}`), tone: dueTone(r.next.word) };
  }
  return { text: t(`stores.assets.status.${r.status}`), tone: statusTone(r.status) };
}

/** On a desk the screen is one viewport: the list scrolls in its box and the passport stands beside it (board). */
function useFit(ref: React.RefObject<HTMLDivElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return undefined;
    const measure = (): void => {
      let y = 0;
      for (let n: HTMLElement | null = el; n !== null; n = n.offsetParent as HTMLElement | null) y += n.offsetTop;
      const dock = el.closest("[data-testid='stores-screen']")?.querySelector<HTMLElement>("[data-testid='stores-dock']")?.offsetHeight ?? 0;
      el.style.setProperty("--sa-h", `${String(Math.max(420, window.innerHeight - y - dock))}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(document.body);
    return () => { window.removeEventListener("resize", measure); ro?.disconnect(); };
  }, [ref]);
}

export const StoresAssetList = withStoresDock(function StoresAssetList(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("hi") ? "hi" : "en";
  const { can, ready } = useAuth();
  const manage = can("stores.assets.manage");
  // Audit fix F5 (#1154): both downloads ask `stores.assets.export` at hospital scope, so only its holder is offered Exports.
  const mayExport = ready && can("stores.assets.export");
  const register = useQuery({ queryKey: ["stores", "assets", "register"], queryFn: assetRegister, retry: false });
  const conds = useQuery({ queryKey: ["stores", "assets", "condemnations"], queryFn: condemnations, retry: false });
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<Chip>("all");
  const [view, setView] = useState<View>("list");
  const [open, setOpen] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  useSlashFocus(searchRef);
  useFit(root);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") { setOpen(null); setStarting(false); } };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, []);

  // The newest proposal per unit (the read is newest first, open ones ranked first).
  const scrap = useMemo(() => {
    const m = new Map<string, WireCondemnation>();
    for (const c of conds.data?.rows ?? []) if (!m.has(c.unit.id) && (OPEN_SCRAP.has(c.status) || c.status === "approved")) m.set(c.unit.id, c);
    return m;
  }, [conds.data]);
  const rows = register.data?.rows ?? [];
  const needle = query.trim().toLowerCase();
  const found = rows.filter((r) => assetMatches(r, needle));
  const count = (c: Chip): number => found.filter((r) => inChip(c, r, scrap)).length;
  const shown = found.filter((r) => inChip(chip, r, scrap));
  const refusedList = register.isError && storesErrorCode(register.error) === "not_permitted";
  // Accounts read Exports, not the register: their Assets opens on the month's exports.
  const shownView: View = view === "list" && refusedList && mayExport ? "exports" : view;
  const chips: Chip[] = ["all", "due", "missing", "repair", "scrap", ...(count("finish") > 0 ? ["finish" as const] : []), ...(mayExport ? ["exports" as const] : [])];
  const pick = (c: Chip): void => {
    if (c === "exports") { setView("exports"); setOpen(null); setStarting(false); } else { setView("list"); setChip(c); }
  };
  const activeChip: Chip = shownView === "exports" ? "exports" : chip;

  return (
    <div ref={root} className="pp sw sa" data-lang={lang} data-testid="stores-asset-list">
      <div className="sw-body">
        <main className="sw-main">
          <Offline />
          <div className="sw-head sa-head">
            <h1>{t("stores.assets.title")}</h1>
            {register.data !== undefined && <span className="sub" data-testid="asset-count">{t("stores.asset.count", { count: rows.length })}</span>}
            <span className="grow" />
            {manage && <button type="button" className="sw-btn" data-testid="asset-start-round" onClick={() => { setOpen(null); setStarting(true); }}>{t("stores.asset.startRound")}</button>}
            {manage && <Link to="/stores/assets/tag" className="sw-pri" data-testid="asset-tag-new">{`+ ${t("stores.asset.tagNew")}`}</Link>}
            <StoresHelp screen="assets" />
          </div>
          <label className="sw-search">
            <SearchIcon />
            <input ref={searchRef} className="in" type="search" autoComplete="off" value={query} onChange={(e) => { setQuery(e.target.value); if (view !== "list") setView("list"); }}
              placeholder={t("stores.asset.search")} aria-label={t("stores.asset.search")} data-testid="asset-search" />
            <span className="kb" aria-hidden="true">/</span>
          </label>
          <div className="sw-chips" role="group" aria-label={t("stores.asset.chips")}>
            {chips.map((c) => {
              const n = c === "exports" ? null : count(c);
              const warn = (c === "due" || c === "missing" || c === "scrap" || c === "finish") && n !== null && n > 0 && activeChip !== c;
              return (
                <button key={c} type="button" className={`sw-chip${warn ? " warn" : ""}`} aria-pressed={activeChip === c} data-testid={`asset-chip-${c}`} onClick={() => pick(c)}>
                  {t(`stores.asset.chip.${c}`)}{n !== null && <b>{n}</b>}
                </button>
              );
            })}
          </div>

          {shownView === "exports" ? <AssetExports lang={lang} />
            : shownView === "desk" ? (
              <section className="sa-view" data-testid="asset-desk-view">
                <div className="sa-viewhead"><h2>{t("stores.asset.deskByTab")}</h2><span className="grow" />
                  <button type="button" className="sa-btn" onClick={() => setView("list")}>{`← ${t("stores.asset.backToList")}`}</button></div>
                <AssetDeskTabs />
              </section>
            ) : (
              <section className="sw-list sa-list" aria-label={t("stores.assets.title")} data-tour="assets-list">
                <div className="sa-grid sa-colhead" aria-hidden="true">
                  <span>{t("stores.asset.col.tag")}</span><span>{t("stores.asset.col.item")}</span><span>{t("stores.asset.col.where")}</span><span>{t("stores.asset.col.state")}</span>
                </div>
                <div className="sa-rows" data-testid="asset-rows">
                  {register.isError ? (
                    <div className="sw-empty" role="alert">{t(refusedList ? "stores.asset.notYours" : "stores.err.loadFailed")}</div>
                  ) : register.data === undefined ? (
                    <div className="sw-empty">{t("stores.requests.loading")}</div>
                  ) : rows.length === 0 ? (
                    <StoresEmpty testId="assets-empty" text={t("stores.asset.none")} hint={t(manage ? "stores.asset.noneHint" : "stores.asset.noneHintReader")}
                      action={manage ? <Link to="/stores/assets/tag" className="gd-empty-act">{`+ ${t("stores.asset.tagNew")}`}</Link> : undefined} />
                  ) : shown.length === 0 ? (
                    <StoresEmpty testId="assets-empty" text={t("stores.asset.noMatch")}
                      action={<button type="button" className="gd-empty-act" onClick={() => { setQuery(""); setChip("all"); }}>{t("stores.today.showAll")}</button>} />
                  ) : shown.map((r) => {
                    const st = rowState(t, r, scrap.get(r.unitId));
                    return (
                      <button key={r.unitId} type="button" className="sw-row sa-row" aria-current={open === r.unitId} data-testid={`asset-row-${r.unitId}`}
                        onClick={() => { setStarting(false); setOpen(r.unitId); }}>
                        <TagNo tagNo={r.tagNo} />
                        <span className="it"><span className="nm">{r.name}</span><span className="gp">{r.category}</span></span>
                        <span className="wh"><span>{r.place}</span>{r.department !== null && r.department !== r.place && <span className="who">{r.department}</span>}</span>
                        <span className={`sa-pill ${st.tone}`}>{st.text}</span>
                      </button>
                    );
                  })}
                </div>
                {register.data !== undefined && (
                  <div className="sw-foot sa-foot" data-testid="asset-foot">
                    <span>{needle === "" ? t("stores.asset.shown", { n: shown.length, total: rows.length }) : t("stores.asset.shownFor", { n: shown.length, total: rows.length, q: query.trim() })}</span>
                    <span className="grow" />
                    <button type="button" className="sa-link" data-testid="asset-desk-link" onClick={() => { setOpen(null); setView("desk"); }}>{t("stores.asset.deskByTab")}</button>
                  </div>
                )}
              </section>
            )}
        </main>
        {open !== null && <AssetDrawer unitId={open} onClose={() => setOpen(null)} />}
        {starting && open === null && <StartRound onClose={() => setStarting(false)} lang={lang} />}
      </div>
    </div>
  );
});

/** One unit's passport in the side drawer (the board's aside). */
function AssetDrawer({ unitId, onClose }: { unitId: string; onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = ["stores", "assets", "unit", unitId];
  const q = useQuery({ queryKey: key, queryFn: () => assetById(unitId), retry: false });
  const refusal = useRefusal();
  const p = q.data;
  return (
    <aside className="sw-drawer sa-drawer" data-testid="asset-drawer" aria-label={p?.access === "full" ? p.unit.name : t("stores.assets.title")}>
      {p?.access === "full" ? (
        <Passport key={unitId} p={p} variant="drawer" onClose={onClose} onChange={(n: WireAssetLookup) => { qc.setQueryData(key, n); }} />
      ) : (
        <div className="sa-pass">
          <div className="sa-ph"><div className="sa-pt"><h2>{t("stores.assets.title")}</h2></div>
            <button type="button" className="x" aria-label={t("stores.asset.close")} onClick={onClose}>×</button></div>
          <div className="sa-pb"><p className="dim" role={q.isError ? "alert" : undefined}>{q.isError ? refusal(q.error) : t("stores.requests.loading")}</p></div>
        </div>
      )}
    </aside>
  );
}

/** "Start a verification round": the open rounds to carry on, or a department to start one for (decision 12). */
function StartRound({ onClose, lang }: { onClose: () => void; lang: string }): React.ReactElement {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const refusal = useRefusal();
  const q = useQuery({ queryKey: ["stores", "assets", "verification"], queryFn: verificationRounds, retry: false });
  const [dept, setDept] = useState("");
  const [said, setSaid] = useState<Said>(null);
  const openRounds = (q.data?.rounds ?? []).filter((r) => r.closedAt === null);
  const depts = q.data?.departments ?? [];
  return (
    <aside className="sw-drawer sa-drawer" data-testid="asset-start-drawer" aria-label={t("stores.asset.startRound")}>
      <div className="sa-pass">
        <div className="sa-ph">
          <div className="sa-pt"><h2>{t("stores.asset.startRound")}</h2><span className="dim" style={{ fontSize: 13 }}>{t("stores.asset.roundWhat")}</span></div>
          <button type="button" className="x" aria-label={t("stores.asset.close")} onClick={onClose}>×</button>
        </div>
        <div className="sa-pb">
          {q.isError && <p className="sa-note no">{refusal(q.error)}</p>}
          {openRounds.length > 0 && (
            <div className="sa-life">
              <span className="tag">{t("stores.asset.openRounds")}</span>
              <ol>
                {openRounds.map((r) => (
                  <li key={r.roundId} style={{ gridTemplateColumns: "minmax(0, 1fr) auto", alignItems: "center" }}>
                    <span className="what">{`${r.department.name} · ${t("stores.asset.startedOn", { day: assetDay(istDay(r.startedAt), lang) })} · ${t("stores.assets.seenOf", { seen: r.seen, expected: r.expected })}`}</span>
                    <Link to="/stores/assets/round" search={{ roundId: r.roundId }} className="sa-btn">{t("stores.asset.carryOn")}</Link>
                  </li>
                ))}
              </ol>
            </div>
          )}
          <div className="sa-sheet">
            <label className="sa-field">
              <span>{t("stores.assets.department")}</span>
              <select aria-label={t("stores.assets.department")} value={dept} onChange={(e) => setDept(e.target.value)} data-testid="round-department">
                <option value="">{t("stores.asset.pickDepartment")}</option>
                {depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <span className="hint">{t("stores.asset.roundHint")}</span>
            </label>
            <Notice n={said} />
            <div className="sa-acts">
              <SubmitButton plain className="sa-btn pri" disabled={dept === ""} data-testid="round-start" onClick={async () => {
                try {
                  const r = await startRound(dept);
                  await navigate({ to: "/stores/assets/round", search: { roundId: r.roundId } });
                } catch (e) { setSaid({ text: refusal(e), ok: false }); }
              }}>{t("stores.asset.startGo")}</SubmitButton>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}

const lastMonth = (): string => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/** Exports (decision 15): the month's additions and removals for Tally, each its own CSV download (one audit event each). */
function AssetExports({ lang }: { lang: string }): React.ReactElement {
  const { t } = useTranslation();
  const refusal = useRefusal();
  const [month, setMonth] = useState(lastMonth());
  const [said, setSaid] = useState<Said>(null);
  const adds = useQuery({ queryKey: ["stores", "assets", "additions", month], queryFn: () => assetAdditions(month), retry: false });
  const rems = useQuery({ queryKey: ["stores", "assets", "removals", month], queryFn: () => assetRemovals(month), retry: false });
  const download = (kind: "additions" | "removals"): void => {
    apiDownload(`/stores/assets/exports/${kind}?month=${encodeURIComponent(month)}&format=csv`, `asset-${kind}-${month}.csv`).catch((e: unknown) => setSaid({ text: refusal(e), ok: false }));
  };
  const empty = (q: { data: unknown; isError: boolean; error: unknown }, n: number): React.ReactNode =>
    q.isError ? <p className="sa-note no">{refusal(q.error)}</p> : q.data === undefined ? <p className="dim">{t("stores.requests.loading")}</p>
      : n === 0 ? <p className="dim" style={{ margin: 0 }}>{t("stores.asset.nothingThisMonth")}</p> : null;
  const addRows = adds.data?.rows ?? [];
  const remRows = rems.data?.rows ?? [];
  return (
    <section className="sa-view" data-testid="asset-exports" aria-label={t("stores.asset.chip.exports")}>
      <div className="sa-viewhead">
        <label className="sa-field" style={{ width: 200 }}>
          <span>{t("stores.assets.month")}</span>
          <input type="month" aria-label={t("stores.assets.month")} value={month} onChange={(e) => setMonth(e.target.value)} />
        </label>
        <span className="grow" />
        <span className="dim" style={{ fontSize: 13 }}>{t("stores.asset.exportsWhat")}</span>
      </div>
      <Notice n={said} />
      <div className="sa-viewhead"><h2>{t("stores.assets.additions")}</h2><span className="grow" />
        <button type="button" className="sa-btn pri" data-testid="download-additions" onClick={() => download("additions")}>{t("stores.asset.downloadCsv")}</button></div>
      {empty(adds, addRows.length) ?? (
        <div className="sa-scroll">
          <table className="sa-table" data-testid="asset-additions">
            <thead><tr>{["tag", "item", "category", "department", "date", "grn"].map((c) => <th key={c}>{t(`stores.assets.col.${c}`)}</th>)}<th>{t("stores.assets.cost")}</th></tr></thead>
            <tbody>
              {addRows.map((r) => (
                <tr key={r.unitId}>
                  <td><TagNo tagNo={r.tagNo} /></td><td>{r.name}</td><td>{r.category}</td><td>{r.department}</td><td>{assetDay(r.putToUse, lang)}</td><td className="tg">{r.grnNo}</td>
                  <td className="n">{r.costPaise === null ? t("stores.assets.costUnknown") : money(r.costPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="sa-viewhead"><h2>{t("stores.assets.removals")}</h2><span className="grow" />
        <button type="button" className="sa-btn" data-testid="download-removals" onClick={() => download("removals")}>{t("stores.asset.downloadCsv")}</button></div>
      {empty(rems, remRows.length) ?? (
        <div className="sa-scroll">
          <table className="sa-table" data-testid="asset-removals">
            <thead><tr>{["tag", "item"].map((c) => <th key={c}>{t(`stores.assets.col.${c}`)}</th>)}{["no", "reason", "method"].map((c) => <th key={c}>{t(`stores.assets.cond.col.${c}`)}</th>)}
              <th>{t("stores.assets.col.date")}</th><th>{t("stores.assets.cond.amount")}</th></tr></thead>
            <tbody>
              {remRows.map((r) => (
                <tr key={r.unitId}>
                  <td><TagNo tagNo={r.tagNo} /></td><td>{r.name}</td><td className="tg">{r.condemnationNo}</td>
                  <td>{t(`stores.assets.cond.r.${r.reason}`)}</td><td>{t(`stores.assets.cond.m.${r.method}`)}</td>
                  <td>{assetDay(r.on, lang)}</td><td className="n">{money(r.amountPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
