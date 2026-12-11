import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ApiError, apiDownload } from "../lib/api";
import { useAuth } from "../lib/auth";
import { assetAdditions, assetLookup, assetRegister, assetRemovals, assetsDue, condemnations, startRound, verificationRounds } from "../lib/assets-api";
import { storesErrorCode } from "../lib/stores-api";
import { StoresEmpty } from "../components/stores/stores-guide";
import { CondemnSheet, DisposeForm, LossForm, Notice, ScanOrType, assetDay, money, useRefusal } from "./stores-assets-kit";
import type { StoresAssetStatus, StoresCondemnationStatus, StoresDueWord, WireAssetNext, WireAssetRegisterRow, WireCondemnation } from "@hmis/contracts";

/**
 * STORES S4a/S4b (#1114) — THE OLD ASSETS DESK BY TAB: Register, Due, Verification, Condemnation (S4b) and Exports, one
 * primary each. #1154 (R9): `/stores/assets` is now the board's list with chips and the passport drawer
 * (`stores-assets-list.tsx`); this desk stays one quiet link away ("Desk by tab"), and `StoresAssets` (`stores-assets.tsx`)
 * frames it for spec #1114's locked D20, which reads its five tabs and the register's words.
 */
const page: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 10 };
const rowStyle: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 8, whiteSpace: "nowrap", overflow: "hidden", minHeight: 44,
  borderBottom: "1px solid var(--line2, #e3e3e3)", padding: "4px 0",
};
const cell: React.CSSProperties = { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" };
const btn: React.CSSProperties = { minHeight: 40, padding: "0 12px", borderRadius: 6, border: "1px solid var(--line, #dfe7e1)", background: "var(--card, #fff)", color: "var(--ink, #132420)", flexShrink: 0 };
const primary: React.CSSProperties = { ...btn, background: "var(--green, #0e6b4e)", borderColor: "var(--green, #0e6b4e)", color: "#fff", fontWeight: 600 };
const word: React.CSSProperties = { flexShrink: 0, fontWeight: 600, padding: "2px 8px", borderRadius: 10, border: "1px solid var(--ink, #222)", fontSize: 13, whiteSpace: "nowrap" };
const input: React.CSSProperties = { minHeight: 44, boxSizing: "border-box", width: "100%" };
const stack: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 4 };
const dim: React.CSSProperties = { color: "var(--dim, #5c6f66)", fontSize: 14, flexShrink: 0 };
const th: React.CSSProperties = { textAlign: "left", padding: "6px 8px", borderBottom: "2px solid var(--ink, #222)", whiteSpace: "nowrap", fontSize: 14 };
const td: React.CSSProperties = { padding: "6px 8px", borderBottom: "1px solid var(--line2, #e3e3e3)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 280 };

function GreyRows({ n = 3 }: { n?: number }): React.ReactElement {
  return <div aria-busy="true">{Array.from({ length: n }, (_, i) => <div key={i} aria-hidden="true" style={{ ...rowStyle, background: "var(--wash, #eee)", borderRadius: 4, marginBottom: 4 }} />)}</div>;
}
function SheetFrame({ children, testId }: { children: React.ReactNode; testId: string }): React.ReactElement {
  return <div data-testid={testId} className="sa-sheet">{children}</div>;
}

/** A status word with a dashed border for the words that need a hand (never colour alone). */
function StatusWord({ status }: { status: StoresAssetStatus }): React.ReactElement {
  const { t } = useTranslation();
  const hot = status === "overdue" || status === "missing" || status === "under_repair" || status === "out_repair";
  return <span data-status={status} style={{ ...word, borderStyle: hot ? "dashed" : "solid" }}>{t(`stores.assets.status.${status}`)}</span>;
}
function DueWord({ w }: { w: StoresDueWord }): React.ReactElement {
  const { t } = useTranslation();
  return <span data-due={w} style={{ ...word, fontWeight: w === "ok" ? 400 : 700, borderStyle: w === "overdue" ? "dashed" : "solid" }}>{t(`stores.assets.due.${w}`)}</span>;
}
/** A proposal's word: Pending, Objected, Approved, then Disposed or Written off. Dashed when it waits on someone. */
function CondWord({ status }: { status: StoresCondemnationStatus }): React.ReactElement {
  const { t } = useTranslation();
  return <span data-cond={status} style={{ ...word, borderStyle: status === "pending" || status === "objected" ? "dashed" : "solid" }}>{t(`stores.assets.cond.status.${status}`)}</span>;
}

type Tab = "register" | "due" | "verification" | "condemnation" | "exports";
const TABS: readonly Tab[] = ["register", "due", "verification", "condemnation", "exports"];


/** The desk's five tabs (Exports only for the export grant: audit fix F5, #1154). */
export function AssetDeskTabs(): React.ReactElement {
  const { t } = useTranslation();
  const { can, ready } = useAuth();
  const [tab, setTab] = useState<Tab>("register");
  // Audit fix F5 (#1154): both downloads ask `stores.assets.export` at hospital scope (`assets.controller.ts`), so a
  // reader without it is not offered the tab (it showed "No permission" beside live Download buttons). Before the
  // grants arrive the tab stays, so it never vanishes from someone who holds it.
  const tabs = ready && !can("stores.assets.export") ? TABS.filter((k) => k !== "exports") : TABS;
  return (
    <div style={page}>
      <div role="tablist" aria-label={t("stores.assets.deskTitle")} style={{ display: "flex", gap: 4, borderBottom: "2px solid var(--ink, #222)", flexWrap: "wrap" }}>
        {tabs.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            style={{ ...btn, border: "none", borderRadius: "6px 6px 0 0", fontWeight: tab === k ? 700 : 400, background: tab === k ? "var(--ink, #222)" : "transparent", color: tab === k ? "var(--paper, #fff)" : "var(--ink, #222)" }}>
            {t(`stores.assets.tab.${k}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === "register" && <RegisterTab />}
        {tab === "due" && <DueTab />}
        {tab === "verification" && <VerificationTab />}
        {tab === "condemnation" && <CondemnationTab />}
        {tab === "exports" && tabs.includes("exports") && <ExportsTab />}
      </div>
    </div>
  );
}

function QueryState({ q, empty, children }: { q: { data: unknown; isError: boolean; error: unknown }; empty: boolean; children: React.ReactNode }): React.ReactElement {
  const { t } = useTranslation();
  if (q.data === undefined && !q.isError) return <GreyRows n={5} />;
  if (q.isError) {
    return <p style={{ margin: 0, fontWeight: 700 }}>{t(storesErrorCode(q.error) === "not_permitted" ? "stores.assets.noPermission" : q.error instanceof ApiError ? "stores.err.failed" : "stores.ticket.offline")}</p>;
  }
  if (empty) return <StoresEmpty text={t("stores.assets.nothingYet")} hint={t("stores.assets.nothingYetHint")} />;
  return <>{children}</>;
}

function NextCell({ next }: { next: WireAssetNext | null }): React.ReactElement {
  const { t, i18n } = useTranslation();
  if (next === null) return <span style={dim}>{t("stores.assets.noDate")}</span>;
  return <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>{`${t(`stores.assets.what.${next.what}`)} ${assetDay(next.date, i18n.language)}`}<DueWord w={next.word} /></span>;
}

function RegisterTab(): React.ReactElement {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "assets", "register"], queryFn: assetRegister, retry: false });
  const rows: WireAssetRegisterRow[] = q.data?.rows ?? [];
  return (
    <section style={stack}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <span style={{ flex: 1 }} />
        <Link to="/stores/assets/tag" style={{ ...primary, display: "inline-flex", alignItems: "center", textDecoration: "none" }}>{t("stores.assets.tagUnits")}</Link>
      </div>
      <QueryState q={q} empty={rows.length === 0}>
        <div style={{ overflowX: "auto", maxWidth: "100%" }}>
          <table data-testid="asset-register" style={{ borderCollapse: "collapse", width: "100%", tableLayout: "auto" }}>
            <thead><tr>{["tag", "item", "category", "status", "place", "department", "next"].map((c) => <th key={c} style={th}>{t(`stores.assets.col.${c}`)}</th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.unitId}>
                  <td style={{ ...td, fontVariantNumeric: "tabular-nums" }}><Link to="/stores/asset" search={{ unit: r.unitId }}>{r.last4}</Link></td>
                  <td style={td}>{r.name}</td>
                  <td style={td}>{r.category}</td>
                  <td style={td}><StatusWord status={r.status} /></td>
                  <td style={td}>{r.place}</td>
                  <td style={td}>{r.department ?? "—"}</td>
                  <td style={td}><NextCell next={r.next} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </QueryState>
    </section>
  );
}

function DueTab(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "assets", "due"], queryFn: assetsDue, retry: false });
  const rows = q.data?.rows ?? [];
  return (
    <QueryState q={q} empty={rows.length === 0}>
      <table data-testid="asset-due" style={{ borderCollapse: "collapse", width: "100%" }}>
        <thead><tr>{["tag", "item", "place", "what", "date"].map((c) => <th key={c} style={th}>{t(`stores.assets.col.${c}`)}</th>)}<th style={th}>{t("stores.assets.col.status")}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.unitId}-${r.what}`}>
              <td style={td}><Link to="/stores/asset" search={{ unit: r.unitId }}>{r.tagNo.slice(-4)}</Link></td>
              <td style={td}>{r.name}</td>
              <td style={td}>{r.place}</td>
              <td style={td}>{t(`stores.assets.what.${r.what}`)}</td>
              <td style={td}>{r.date === null ? "—" : assetDay(r.date, i18n.language)}</td>
              <td style={td}><DueWord w={r.word} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </QueryState>
  );
}

function VerificationTab(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const refusal = useRefusal();
  const q = useQuery({ queryKey: ["stores", "assets", "verification"], queryFn: verificationRounds, retry: false });
  const [dept, setDept] = useState("");
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const depts = q.data?.departments ?? [];
  const rounds = q.data?.rounds ?? [];
  return (
    <section style={stack}>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
        <label style={{ ...stack, minWidth: 240 }}>
          <span>{t("stores.assets.department")}</span>
          <select aria-label={t("stores.assets.department")} value={dept} onChange={(e) => setDept(e.target.value)} style={input}>
            <option value="" />
            {depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <button type="button" style={{ ...primary, minHeight: 44 }} disabled={dept === ""}
          onClick={() => startRound(dept).then(() => qc.invalidateQueries({ queryKey: ["stores", "assets", "verification"] })).catch((e: unknown) => setNotice({ text: refusal(e), ok: false }))}>
          {t("stores.assets.startRound")}
        </button>
      </div>
      <Notice n={notice} />
      <QueryState q={q} empty={rounds.length === 0}>
        {rounds.map((r) => (
          <div key={r.roundId} style={rowStyle}>
            <span style={cell}>{`${r.department.name} · ${assetDay(r.startedAt.slice(0, 10), i18n.language)} · ${t("stores.assets.seenOf", { seen: r.seen, expected: r.expected })}`}</span>
            {r.closedAt === null
              ? <Link to="/stores/assets/round" search={{ roundId: r.roundId }} style={{ ...btn, display: "inline-flex", alignItems: "center", textDecoration: "none" }}>{t("stores.assets.openRound")}</Link>
              : <span style={word}>{`${t("stores.assets.roundClosed")} · ${t("stores.assets.notSeen")} ${String(r.notSeen.length)} · ${t("stores.assets.wrongPlace")} ${String(r.wrongPlace.length)}`}</span>}
          </div>
        ))}
      </QueryState>
    </section>
  );
}

/**
 * S4b (#1114, decisions 13, 14) — the Condemnation tab: every proposal with its signatures and its word, open ones first.
 * One primary, Propose (type the tag's last four, pick a reason). An approved condemnation opens its disposal (scrap
 * sale, buy-back, e-waste recycler); an approved loss its write-off (the inquiry note's number).
 */
function CondemnationTab(): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const refusal = useRefusal();
  const q = useQuery({ queryKey: ["stores", "assets", "condemnations"], queryFn: condemnations, retry: false });
  const rows = q.data?.rows ?? [];
  const [proposing, setProposing] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const refresh = (text: string): void => { setOpen(null); setProposing(false); setNotice({ text, ok: true }); void qc.invalidateQueries({ queryKey: ["stores", "assets"] }); };
  const fail = (e: unknown): void => setNotice({ text: refusal(e), ok: false });
  return (
    <section style={stack}>
      <div style={{ display: "flex" }}><span style={{ flex: 1 }} /><button type="button" style={primary} onClick={() => { setNotice(null); setProposing(true); }}>{t("stores.assets.propose")}</button></div>
      <Notice n={notice} />
      {proposing && <ProposeByTag onDone={() => refresh(t("stores.assets.cond.proposed"))} onFail={fail} onCancel={() => setProposing(false)} />}
      <QueryState q={q} empty={rows.length === 0}>
        <table data-testid="asset-condemnations" style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr>{["no", "tag", "item", "reason", "signed", "status"].map((c) => <th key={c} style={th}>{t(`stores.assets.cond.col.${c}`)}</th>)}<th style={th} /></tr></thead>
          <tbody>
            {rows.map((c) => (
              <CondRow key={c.id} c={c} open={open === c.id} onToggle={() => setOpen(open === c.id ? null : c.id)} onDone={refresh} onFail={fail} />
            ))}
          </tbody>
        </table>
      </QueryState>
    </section>
  );
}

function signedOf(c: WireCondemnation): string {
  return `${String(c.seats.filter((x) => x.signed?.kind === "sign").length)}/${String(c.seats.length)}`;
}

function CondRow({ c, open, onToggle, onDone, onFail }: { c: WireCondemnation; open: boolean; onToggle: () => void; onDone: (text: string) => void; onFail: (e: unknown) => void }): React.ReactElement {
  const { t } = useTranslation();
  const act = c.can.dispose ? "stores.assets.cond.dispose" : c.can.writeOff ? "stores.assets.cond.writeOff" : c.can.sign ? "stores.assets.cond.sign" : null;
  return (
    <>
      <tr>
        <td style={td}>{c.condNo}</td>
        <td style={td}><Link to="/stores/asset" search={{ unit: c.unit.id }}>{c.unit.last4}</Link></td>
        <td style={td}>{c.unit.name}</td>
        <td style={td}>{t(`stores.assets.cond.r.${c.reason}`)}</td>
        <td style={td}>{signedOf(c)}</td>
        <td style={td}><CondWord status={c.status} /></td>
        <td style={td}>
          {act === "stores.assets.cond.sign"
            ? <Link to="/stores/condemn" search={{ c: c.id }} style={{ ...btn, display: "inline-flex", alignItems: "center", textDecoration: "none" }}>{t(act)}</Link>
            : act !== null && <button type="button" style={btn} onClick={onToggle}>{t(act)}</button>}
        </td>
      </tr>
      {open && (
        <tr><td colSpan={7} style={{ ...td, whiteSpace: "normal", maxWidth: "none" }}>
          {c.can.dispose ? <DisposeForm c={c} onDone={() => onDone(t("stores.assets.cond.disposedDone"))} onFail={onFail} />
            : <LossForm c={c} onDone={() => onDone(t("stores.assets.cond.writtenOffDone"))} onFail={onFail} />}
        </td></tr>
      )}
    </>
  );
}

/** Propose from the desk: the tag's last four (or a scan), the reason; the server finds the unit. */
function ProposeByTag({ onDone, onFail, onCancel }: { onDone: () => void; onFail: (e: unknown) => void; onCancel: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const [unit, setUnit] = useState<{ id: string; name: string; last4: string } | null>(null);
  if (unit === null) {
    return (
      <SheetFrame testId="asset-propose">
        <ScanOrType onCode={(code) => assetLookup(code).then((p) => {
          if (p.access === "full") setUnit({ id: p.unit.id, name: p.unit.name, last4: p.unit.last4 });
          else if (p.access === "choose" && p.matches[0] !== undefined) setUnit({ id: p.matches[0].unitId, name: p.matches[0].name, last4: p.matches[0].tagNo.slice(-4) });
        }).catch(onFail)} />
        <button type="button" style={{ ...btn, alignSelf: "flex-start" }} onClick={onCancel}>{t("stores.assets.cancel")}</button>
      </SheetFrame>
    );
  }
  return (
    <>
      <strong>{`${unit.name} · ${unit.last4}`}</strong>
      <CondemnSheet unitId={unit.id} onDone={onDone} onFail={onFail} onCancel={onCancel} />
    </>
  );
}

const lastMonth = (): string => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

function ExportsTab(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const refusal = useRefusal();
  const [month, setMonth] = useState(lastMonth());
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const q = useQuery({ queryKey: ["stores", "assets", "additions", month], queryFn: () => assetAdditions(month), retry: false });
  const rows = q.data?.rows ?? [];
  return (
    <section style={stack}>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
        <label style={{ ...stack, width: 200 }}>
          <span>{t("stores.assets.month")}</span>
          <input type="month" aria-label={t("stores.assets.month")} value={month} onChange={(e) => setMonth(e.target.value)} style={input} />
        </label>
        <strong style={{ flex: 1 }}>{t("stores.assets.additions")}</strong>
        <button type="button" style={{ ...primary, minHeight: 44 }}
          onClick={() => apiDownload(`/stores/assets/exports/additions?month=${encodeURIComponent(month)}&format=csv`, `asset-additions-${month}.csv`).catch((e: unknown) => setNotice({ text: refusal(e), ok: false }))}>
          {t("stores.assets.download")}
        </button>
      </div>
      <Notice n={notice} />
      <QueryState q={q} empty={rows.length === 0}>
        <table data-testid="asset-additions" style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr>{["tag", "item", "category", "department", "date", "grn"].map((c) => <th key={c} style={th}>{t(`stores.assets.col.${c}`)}</th>)}<th style={th}>{t("stores.assets.cost")}</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.unitId}>
                <td style={td}>{r.tagNo.slice(-4)}</td><td style={td}>{r.name}</td><td style={td}>{r.category}</td><td style={td}>{r.department}</td>
                <td style={td}>{assetDay(r.putToUse, i18n.language)}</td><td style={td}>{r.grnNo}</td>
                <td style={{ ...td, textAlign: "right" }}>{r.costPaise === null ? t("stores.assets.costUnknown") : money(r.costPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </QueryState>
      <Removals month={month} onFail={(e) => setNotice({ text: refusal(e), ok: false })} />
    </section>
  );
}

/** Decision 15: the month's removals for Tally (condemnation, reason, sale amount, invoice), and its one download. */
function Removals({ month, onFail }: { month: string; onFail: (e: unknown) => void }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "assets", "removals", month], queryFn: () => assetRemovals(month), retry: false });
  const rows = q.data?.rows ?? [];
  return (
    <section style={{ ...stack, marginTop: 12 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <strong style={{ flex: 1 }}>{t("stores.assets.removals")}</strong>
        <button type="button" style={{ ...btn, minHeight: 44 }}
          onClick={() => apiDownload(`/stores/assets/exports/removals?month=${encodeURIComponent(month)}&format=csv`, `asset-removals-${month}.csv`).catch(onFail)}>
          {t("stores.assets.download")}
        </button>
      </div>
      <QueryState q={q} empty={rows.length === 0}>
        <table data-testid="asset-removals" style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr>{["tag", "item", "no", "reason", "method", "date"].map((c) => <th key={c} style={th}>{t(c === "no" || c === "reason" || c === "method" ? `stores.assets.cond.col.${c}` : `stores.assets.col.${c}`)}</th>)}<th style={th}>{t("stores.assets.cond.amount")}</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.unitId}>
                <td style={td}>{r.tagNo.slice(-4)}</td><td style={td}>{r.name}</td><td style={td}>{r.condemnationNo}</td>
                <td style={td}>{t(`stores.assets.cond.r.${r.reason}`)}</td><td style={td}>{t(`stores.assets.cond.m.${r.method}`)}</td>
                <td style={td}>{assetDay(r.on, i18n.language)}</td><td style={{ ...td, textAlign: "right" }}>{money(r.amountPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </QueryState>
    </section>
  );
}
