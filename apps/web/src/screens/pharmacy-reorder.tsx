import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "../lib/auth";
import {
  acceptLevelSuggestions, fetchLevelSuggestions, fetchReorderAdvice, fetchShortBook, pharmacyErrorText, rejectLevelSuggestion, resolveShortBook,
  runLevelSuggestions,
} from "../lib/pharmacy-api";
import { rupees, setStockLevel } from "../lib/purchase-api";
import { materialsErrorText } from "../lib/materials-api";
import { Button } from "@/components/ui/button";
import { OfficeHead } from "./pharmacy-office/office-page";
import type { WireLevel, WireLevelRow, WireReorderLine } from "../lib/pharmacy-api";
import { dateLocale } from "../lib/date-locale";

/**
 * ═══ PHARMACY P4 — THE REORDER LIST ═══
 *
 * Doc 16 §9's Replenishment, drafting tier: the server says what the counter will run out of and
 * which store holds it; people act. "Print requisition" prints the lines with a suggestion, which
 * is what a pharmacist walks to the main store with today. The two-sided issue happens in
 * materials, by the storekeeper, as it always has.
 *
 * P8 adds the shelf's other risk below the list: batches that will expire before the counter's pace
 * sells them (send them back while there is time), and stock already past its date (quarantine).
 */
/** The line's state as the board's pill (B5): out is red, reorder gold, fine pine, no use plain. */
const PILL: Record<WireReorderLine["status"], string> = {
  stock_out: "pill rd", reorder: "pill gd", ok: "pill on", no_movement: "pill",
};

export function PharmacyReorder(): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  const advice = useQuery({ queryKey: ["pharmacy", "reorder"], queryFn: fetchReorderAdvice });
  const w = advice.data?.window;
  /* PARITY P2 — whoever raises orders sets the levels, here, in place. */
  const canLevel = can("materials.po.raise") && advice.data?.store !== undefined;
  return (
    <div className="space-y-4" data-testid="pharmacy-reorder">
      <style>{"@media print { body * { visibility: hidden; } .reorder-print, .reorder-print * { visibility: visible; } .reorder-print { position: absolute; left: 0; top: 0; } .reorder-print .no-need { display: none; } }"}</style>
      {/* B5 — inside the office the page heading is the office's; the link goes to the orders it feeds, not to the office it is in. */}
      <OfficeHead
        title={t("pharmacyReorder.title")}
        lead={w === undefined ? null : t("pharmacyReorder.intro", { days: w.days, min: w.minCoverDays, target: w.targetCoverDays })}
      >
        {can("materials.po.raise") && (
          <Link to="/pharmacy/office" search={{ view: "buy", page: "orders" }} className="text-sm underline" data-testid="reorder-office-link">{t("pharmacyReorder.toOrders")}</Link>
        )}
      </OfficeHead>
      <ShortBook />
      {can("materials.po.raise") && <LevelSuggestions />}
      {advice.error !== null && <p role="alert" className="text-sm text-red-600">{pharmacyErrorText(advice.error, t)}</p>}
      {advice.data !== undefined && advice.data.items.length === 0 && <p className="text-sm">{t("pharmacyReorder.none")}</p>}
      {advice.data !== undefined && advice.data.items.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="ofp-label flex-1">{t("pharmacyReorder.listTitle", { count: advice.data.items.length })}</h2>
            <Button type="button" variant="outline" onClick={() => window.print()}>{t("pharmacyReorder.print")}</Button>
          </div>
          <div className="reorder-print ofp-box ofp-scroll">
            <table className="ofp-table min-w-[64rem]">
              <thead>
                <tr>
                  <th>{t("pharmacyReorder.item")}</th>
                  <th>{t("pharmacyReorder.status")}</th>
                  <th>{t("pharmacyReorder.available")}</th>
                  <th>{t("pharmacyReorder.used", { days: w?.days ?? 30 })}</th>
                  <th>{t("pharmacyReorder.cover")}</th>
                  <th>{t("pharmacyReorder.suggest")}</th>
                  <th>{t("pharmacyReorder.source")}</th>
                  <th>{t("pharmacyReorder.p2.levels")}</th>
                  <th>{t("pharmacyReorder.p2.onOrder")}</th>
                  <th>{t("pharmacyReorder.p2.toBuy")}</th>
                </tr>
              </thead>
              <tbody>
                {advice.data.items.map((l) => (
                  <tr key={l.itemId} data-testid={`reorder-${l.code}`} className={l.suggestBase === 0 && (l.orderBase ?? 0) === 0 ? "no-need" : ""}>
                    <td>{l.name} <span className="text-xs text-muted-foreground">{l.code}</span></td>
                    <td><span className={PILL[l.status] ?? "pill"}>{t(`pharmacyReorder.${l.status}`)}</span></td>
                    <td>{l.available} {l.baseUom}</td>
                    <td>{l.usedInWindow}</td>
                    <td>
                      {l.daysOfCover === null ? t("pharmacyReorder.noCover") : l.daysOfCover}
                      {l.unsoldByExpiry > 0 && (
                        <span className="block text-xs text-amber-800">{t("pharmacyReorder.unsoldHint", { n: l.unsoldByExpiry })}</span>
                      )}
                    </td>
                    <td>{l.suggestBase === 0 ? "" : `${String(l.suggestBase)} ${l.baseUom}${l.suggestPacks !== null ? ` (${l.suggestPacks})` : ""}`}</td>
                    <td>
                      {l.suggestBase === 0 ? "" : l.source === null
                        ? t("pharmacyReorder.purchase")
                        : t("pharmacyReorder.sourceHas", { store: l.source.storeName, n: l.source.available })}
                    </td>
                    <td>
                      {canLevel
                        ? <LevelsCell itemId={l.itemId} code={l.code} storeResourceId={advice.data.store!.id} levels={l.levels ?? null} />
                        : l.levels == null ? "" : `${String(l.levels.minBase)} / ${String(l.levels.reorderBase)} / ${String(l.levels.maxBase)}`}
                    </td>
                    <td className="py-1 pr-3" data-testid={`on-order-${l.code}`}>
                      {(l.onOrderBase ?? 0) > 0 ? `${String(l.onOrderBase)} ${l.baseUom}` : ""}
                      {(l.inDraftBase ?? 0) > 0 && <span className="block text-xs text-muted-foreground">{t("pharmacyReorder.p2.inDraft", { n: l.inDraftBase })}</span>}
                    </td>
                    <td className="py-1 pr-3" data-testid={`to-buy-${l.code}`}>{(l.orderBase ?? 0) > 0 ? `${String(l.orderBase)} ${l.baseUom}` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {advice.data !== undefined && w !== undefined && (
        <section className="space-y-2" data-testid="reorder-expiring">
          <h2 className="ofp-label">{t("pharmacyReorder.expiringTitle", { days: w.nearExpiryDays })}</h2>
          <p className="max-w-3xl text-sm text-muted-foreground">{t("pharmacyReorder.expiringIntro")}</p>
          {advice.data.expiring.length === 0
            ? <p className="text-sm">{t("pharmacyReorder.noneExpiring", { days: w.nearExpiryDays })}</p>
            : (
              <div className="ofp-box ofp-scroll">
                <table className="ofp-table min-w-[44rem]">
                  <thead>
                    <tr>
                      <th>{t("pharmacyReorder.item")}</th>
                      <th>{t("pharmacyReorder.batch")}</th>
                      <th>{t("pharmacyReorder.expiry")}</th>
                      <th>{t("pharmacyReorder.daysLeft")}</th>
                      <th>{t("pharmacyReorder.available")}</th>
                      <th>{t("pharmacyReorder.unsold")}</th>
                      <th>{t("pharmacyReorder.action")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {advice.data.expiring.map((e) => (
                      <tr key={e.batchId} data-testid={`expiring-${e.batchNo}`}>
                        <td>{e.name} <span className="text-xs text-muted-foreground">{e.code}</span></td>
                        <td>{e.batchNo}</td>
                        <td>{e.expiryDate}</td>
                        <td>{e.daysLeft === 0 ? t("pharmacyReorder.lastDay") : e.daysLeft}</td>
                        <td>{e.available} {e.baseUom}</td>
                        <td>{e.unsoldByExpiry === 0 ? "" : `${String(e.unsoldByExpiry)} ${e.baseUom}`}</td>
                        <td>
                          <span className={e.action === "move_back" ? "pill gd" : "pill on"}>
                            {t(`pharmacyReorder.${e.action}`)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </section>
      )}
      {advice.data !== undefined && advice.data.expiredOnShelf.length > 0 && (
        <section className="space-y-2" data-testid="reorder-expired">
          <h2 className="ofp-label ofp-red">{t("pharmacyReorder.expiredTitle")}</h2>
          <p className="max-w-3xl text-sm text-muted-foreground">{t("pharmacyReorder.expiredIntro")}</p>
          <ul className="ofp-box ofp-rows">
            {advice.data.expiredOnShelf.map((e) => (
              <li key={e.batchId} data-testid={`expired-${e.batchNo}`}>
                {e.name} <span className="text-xs text-muted-foreground">{e.code}</span> · {t("pharmacyReorder.batch")} {e.batchNo} · {t("pharmacyReorder.expiry")} {e.expiryDate} · {t("pharmacyReorder.onHand")} {e.onHand} {e.baseUom}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * PARITY P2 — min / reorder / max for one item at the counter's store, typed in place. ⏎ saves; the
 * server holds `0 ≤ min ≤ reorder < max` and says so in the operator's language when it does not.
 */
function LevelsCell({ itemId, code, storeResourceId, levels }: {
  itemId: string; code: string; storeResourceId: string; levels: { minBase: number; reorderBase: number; maxBase: number } | null;
}): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [v, setV] = useState({
    min: levels === null ? "" : String(levels.minBase),
    reorder: levels === null ? "" : String(levels.reorderBase),
    max: levels === null ? "" : String(levels.maxBase),
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = levels === null
    ? v.min !== "" || v.reorder !== "" || v.max !== ""
    : v.min !== String(levels.minBase) || v.reorder !== String(levels.reorderBase) || v.max !== String(levels.maxBase);
  const save = async (): Promise<void> => {
    if (!dirty || busy) return;
    setBusy(true); setError(null);
    try {
      await setStockLevel({ itemId, storeResourceId, minBase: Number(v.min || "0"), reorderBase: Number(v.reorder || "0"), maxBase: Number(v.max || "0") });
      await qc.invalidateQueries({ queryKey: ["pharmacy", "reorder"] });
    } catch (e) {
      setError(materialsErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  const box = (k: "min" | "reorder" | "max"): React.ReactElement => (
    <input
      aria-label={t(`pharmacyReorder.p2.${k}`, { code })}
      className="w-14 rounded border px-1 py-0.5 text-right"
      inputMode="numeric"
      value={v[k]}
      onChange={(e) => setV((p) => ({ ...p, [k]: e.target.value.replace(/[^0-9]/g, "") }))}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }}
    />
  );
  return (
    <form className="flex items-center gap-1 whitespace-nowrap" onSubmit={(e) => { e.preventDefault(); void save(); }} data-testid={`levels-${code}`}>
      {box("min")}<span>/</span>{box("reorder")}<span>/</span>{box("max")}
      {dirty && <Button type="submit" size="sm" variant="outline" disabled={busy}>{t("pharmacyReorder.p2.save")}</Button>}
      {error !== null && <span role="alert" className="block text-xs text-red-600">{error}</span>}
    </form>
  );
}

const IST_WHEN = { format: (d: Date | number): string => new Intl.DateTimeFormat(dateLocale(), { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(d) };

/**
 * ═══ PARITY P1 — THE SHORT BOOK, AT THE TOP OF THE REORDER LIST ═══
 *
 * What the counter said it was out of — by `N` at the desk, from a declined line, or from the agent's
 * draft a pharmacist confirmed — oldest first, with who said so and when. These rows are what the
 * shelf figures below cannot show: a drug the hospital does not stock at all has no reorder row.
 * P2's purchase-order draft reads the same rows. Closing a row is the counter's act
 * (`pharmacy.dispense.place`): ordered, received, or dismissed.
 */
function ShortBook(): React.ReactElement | null {
  const { t } = useTranslation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const book = useQuery({ queryKey: ["pharmacy", "short-book"], queryFn: fetchShortBook, retry: false });
  const [error, setError] = useState<string | null>(null);
  const canResolve = can("pharmacy.dispense.place");
  const resolve = async (id: string, how: "ordered" | "received" | "dismissed"): Promise<void> => {
    setError(null);
    try {
      await resolveShortBook(id, how);
      await qc.invalidateQueries({ queryKey: ["pharmacy", "short-book"] });
    } catch (e) {
      setError(pharmacyErrorText(e, t));
    }
  };
  if (book.data === undefined) return null;
  const rows = book.data.entries;
  return (
    <section className="space-y-2" data-testid="reorder-short-book">
      <h2 className="ofp-label">{t("pharmacyReorder.short.title", { count: rows.length })}</h2>
      <p className="max-w-3xl text-sm text-muted-foreground">{t("pharmacyReorder.short.intro")}</p>
      {error !== null && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {rows.length === 0 ? <p className="text-sm">{t("pharmacyReorder.short.none")}</p> : (
        <div className="ofp-box ofp-scroll">
          <table className="ofp-table min-w-[40rem]">
            <thead>
              <tr>
                <th>{t("pharmacyReorder.item")}</th>
                <th>{t("pharmacyReorder.short.store")}</th>
                <th>{t("pharmacyReorder.short.noted")}</th>
                <th>{t("pharmacyReorder.short.qty")}</th>
                <th>{t("pharmacyReorder.short.from")}</th>
                {canResolve && <th />}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-testid={`short-${r.id}`}>
                  <td>
                    {r.drugName}{r.itemId === null && <span className="ml-1 rounded bg-muted px-1 text-xs text-muted-foreground">{t("pharmacyReorder.short.notStocked")}</span>}
                    {/* Spec #1067 — a PO sent with the item marks the row on order; it stays open until the goods are posted. */}
                    {r.purchaseOrderId != null && (
                      <span className="pill on ml-1 whitespace-nowrap" data-testid={`short-on-order-${r.id}`}>{t("pharmacyReorder.short.onOrder", { po: r.poNo ?? "" })}</span>
                    )}
                  </td>
                  {/* #1064 follow-up — one pharmacy buys for both counters: which counter's shelf is short. */}
                  <td className="whitespace-nowrap" data-testid={`short-store-${r.id}`}>{r.storeCode === "PHARM-OPD" ? t("pharmacyReorder.short.stores.opd") : r.storeCode === "PHARM-RETAIL" ? t("pharmacyReorder.short.stores.walkIn") : (r.storeCode ?? "")}</td>
                  <td>{IST_WHEN.format(new Date(r.notedAt))} · {r.notedByName ?? "—"}</td>
                  {/* Spec #1064 — a row patients asked for carries how often and how much; a hand-noted row its wanted quantity. */}
                  <td>
                    {r.qtyWanted ?? ((r.askedQtyBase ?? 0) > 0 ? r.askedQtyBase : "")}
                    {(r.receivedBase ?? 0) > 0 && wantedOf(r) > 0 && (
                      <span className="block text-xs text-muted-foreground">{t("pharmacyReorder.short.receivedOf", { got: r.receivedBase, of: wantedOf(r) })}</span>
                    )}
                  </td>
                  <td>
                    {t(`pharmacyReorder.short.source.${r.source}`)}
                    {(r.askedCount ?? 0) > 0 && <span className="ml-1 text-xs text-muted-foreground" data-testid={`short-asked-${r.id}`}>· {t("pharmacyReorder.short.asked", { count: r.askedCount })}</span>}
                  </td>
                  {canResolve && (
                    <td className="whitespace-nowrap">
                      {(["ordered", "received", "dismissed"] as const).map((how) => (
                        <Button key={how} type="button" size="sm" variant="outline" className="mr-1" onClick={() => void resolve(r.id, how)}>
                          {t(`pharmacyReorder.short.${how}`)}
                        </Button>
                      ))}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Spec #1067 — what a short-book row wants: the quantity noted or what patients asked for, whichever is larger. */
function wantedOf(r: { qtyWanted: number | null; askedQtyBase?: number }): number {
  return Math.max(r.qtyWanted ?? 0, r.askedQtyBase ?? 0);
}

const levelText = (l: WireLevel | null, none: string): string =>
  (l === null ? none : `${String(l.minBase)} / ${String(l.reorderBase)} / ${String(l.maxBase)}`);
/** A change in stock held, signed: +₹600.00, −₹800.00. */
const signedRupees = (paise: number): string => (paise === 0 ? rupees(0) : `${paise > 0 ? "+" : "−"}${rupees(Math.abs(paise))}`);

/**
 * ═══ SPEC #1067 — THE WEEK'S SUGGESTED LEVELS, A PREVIEW ═══
 *
 * The Monday 06:00 IST run (or Run now) suggests min / reorder / max for every item at the two counters from 90 days of
 * sales (decision 0101's cover rule, ruling 0103 Q4). Each row shows the level now, the suggestion, the use, the lead
 * time, the class and its ₹ impact (the midpoint change × the latest cost); the total sits at the top. Nothing
 * changes until a person accepts — one, or every ticked row; Reject needs a reason and hides the item for 4 weeks.
 * Only who sets levels today (`materials.po.raise`) sees it.
 */
function LevelSuggestions(): React.ReactElement | null {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const preview = useQuery({ queryKey: ["pharmacy", "reorder", "levels"], queryFn: fetchLevelSuggestions, retry: false });
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* A phone reads a card per item; the desk the table. jsdom has no matchMedia, so a test renders the table. */
  const narrow = useNarrow(640);
  const refresh = async (): Promise<void> => {
    await qc.invalidateQueries({ queryKey: ["pharmacy", "reorder"] });
  };
  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(pharmacyErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  const accept = (ids: readonly string[]): Promise<void> => act(async () => {
    await acceptLevelSuggestions(ids);
    setTicked(new Set());
  });
  if (preview.error !== null) return <p role="alert" className="text-sm text-red-600">{pharmacyErrorText(preview.error, t)}</p>;
  const data = preview.data;
  if (data === undefined) return null;
  const toggle = (id: string): void => setTicked((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const next = IST_WHEN.format(new Date(data.nextRunAt));
  return (
    <section className="space-y-2" data-testid="levels-suggest">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="ofp-label flex-1">{t("pharmacyReorder.sugg.title")}</h2>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void act(runLevelSuggestions)}>{t("pharmacyReorder.sugg.runNow")}</Button>
      </div>
      <p className="max-w-3xl text-sm text-muted-foreground">
        {data.lastRun === null
          ? t("pharmacyReorder.sugg.never", { next })
          : t("pharmacyReorder.sugg.lastRun", { when: IST_WHEN.format(new Date(data.lastRun.at)), count: data.lastRun.itemsChecked, next })}
        <span className="hidden sm:inline">{" · "}{t("pharmacyReorder.sugg.intro")}</span>
      </p>
      {error !== null && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {data.rows.length === 0 ? <p className="text-sm">{t("pharmacyReorder.sugg.none")}</p> : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="flex-1 text-sm font-medium" data-testid="levels-total">
              {t("pharmacyReorder.sugg.total", { amount: "" })}<span className="whitespace-nowrap">{signedRupees(data.totalImpactPaise)}</span>
            </p>
            <Button type="button" size="sm" disabled={busy || ticked.size === 0} onClick={() => void accept([...ticked])}>
              {t("pharmacyReorder.sugg.acceptTicked", { count: ticked.size })}
            </Button>
          </div>
          {narrow ? (
            <ul className="space-y-2" data-testid="levels-cards">
              {data.rows.map((r) => (
                <LevelRow key={r.id} narrow row={r} ticked={ticked.has(r.id)} busy={busy} onTick={() => toggle(r.id)}
                  onAccept={() => void accept([r.id])} onReject={(reason) => act(() => rejectLevelSuggestion(r.id, reason))} />
              ))}
            </ul>
          ) : (
          <div className="ofp-box ofp-scroll">
            <table className="ofp-table min-w-[60rem]">
              <thead>
                <tr>
                  <th />
                  <th>{t("pharmacyReorder.item")}</th>
                  <th>{t("pharmacyReorder.short.store")}</th>
                  <th>{t("pharmacyReorder.sugg.now")}</th>
                  <th>{t("pharmacyReorder.sugg.suggested")}</th>
                  <th>{t("pharmacyReorder.sugg.use")}</th>
                  <th>{t("pharmacyReorder.sugg.lead")}</th>
                  <th>{t("pharmacyReorder.sugg.cls")}</th>
                  <th>{t("pharmacyReorder.sugg.impact")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <LevelRow key={r.id} narrow={false} row={r} ticked={ticked.has(r.id)} busy={busy} onTick={() => toggle(r.id)}
                    onAccept={() => void accept([r.id])} onReject={(reason) => act(() => rejectLevelSuggestion(r.id, reason))} />
                ))}
              </tbody>
            </table>
          </div>
          )}
        </>
      )}
      {data.setByHand.length > 0 && (
        <details className="text-sm" data-testid="levels-by-hand">
          <summary className="cursor-pointer">{t("pharmacyReorder.sugg.byHand", { count: data.setByHand.length })}</summary>
          <ul className="ofp-box ofp-rows mt-1">
            {data.setByHand.map((r) => (
              <li key={r.id}>
                {r.name} <span className="text-xs text-muted-foreground">{storeWord(r.storeCode, t)}</span>
                {" · "}{t(r.kind === "expiry_near" ? "pharmacyReorder.sugg.expiryNear" : "pharmacyReorder.sugg.tooFew")}
                {" · "}<span className="text-muted-foreground">{t("pharmacyReorder.sugg.sales", { count: r.sales })}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function storeWord(code: string, t: (k: string) => string): string {
  return code === "PHARM-OPD" ? t("pharmacyReorder.short.stores.opd") : code === "PHARM-RETAIL" ? t("pharmacyReorder.short.stores.walkIn") : code;
}

/** True below `px`. jsdom has no `matchMedia`, so a test renders the wide layout (the office's `useNarrow`). */
function useNarrow(px: number): boolean {
  const query = `(max-width: ${String(px)}px)`;
  const [narrow, setNarrow] = useState(() => typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const m = window.matchMedia(query);
    const on = (): void => setNarrow(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return narrow;
}

/**
 * One suggestion: tick, Accept, or Reject with a reason (nothing is sent until the reason is typed). A table row at the
 * desk; a card on a phone, the suggestion and its ₹ first.
 */
function LevelRow({ row: r, narrow, ticked, busy, onTick, onAccept, onReject }: {
  row: WireLevelRow; narrow: boolean; ticked: boolean; busy: boolean; onTick: () => void; onAccept: () => void; onReject: (reason: string) => Promise<void>;
}): React.ReactElement {
  const { t } = useTranslation();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const tick = <input type="checkbox" checked={ticked} onChange={onTick} aria-label={t("pharmacyReorder.sugg.tick", { name: r.name })} />;
  const impact = r.impactPaise === null ? "—" : signedRupees(r.impactPaise);
  const cls = `${r.vedClass} · ${r.abcClass}`;
  const actions = !rejecting ? (
    <>
      <Button type="button" size="sm" variant="outline" className="mr-1" disabled={busy} onClick={onAccept}>{t("pharmacyReorder.sugg.accept")}</Button>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setRejecting(true)}>{t("pharmacyReorder.sugg.reject")}</Button>
    </>
  ) : (
    <form className="flex flex-wrap items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (reason.trim() !== "") void onReject(reason.trim()); }}>
      <input
        className="w-40 rounded border px-1 py-0.5" value={reason} maxLength={500} autoFocus placeholder={t("pharmacyReorder.sugg.whyShort")}
        aria-label={t("pharmacyReorder.sugg.why", { name: r.name })} onChange={(e) => setReason(e.target.value)}
      />
      <Button type="submit" size="sm" variant="outline" disabled={busy || reason.trim() === ""}>{t("pharmacyReorder.sugg.rejectWith")}</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => { setRejecting(false); setReason(""); }}>{t("pharmacyReorder.sugg.cancel")}</Button>
    </form>
  );
  if (narrow) {
    return (
      <li className="ofp-box space-y-1 p-2" data-testid={`level-card-${r.code}-${r.storeCode}`}>
        <div className="flex items-start gap-2">
          {tick}
          <span className="flex-1 font-medium">{r.name} <span className="text-xs font-normal text-muted-foreground">{storeWord(r.storeCode, t)}</span></span>
          <span className="whitespace-nowrap text-sm">{impact}</span>
        </div>
        <div className="text-sm">
          <b>{levelText(r.suggested, "")}</b>{" "}
          <span className="text-muted-foreground">· {t("pharmacyReorder.sugg.now")} {levelText(r.current, t("pharmacyReorder.sugg.noLevel"))}</span>
        </div>
        <div className="text-xs text-muted-foreground">
          {t("pharmacyReorder.sugg.perDay", { n: r.usePerDay, uom: r.baseUom })} · {t("pharmacyReorder.sugg.lead")} {t("pharmacyReorder.sugg.leadDays", { count: r.leadDays })} · {cls}
        </div>
        <div className="pt-1">{actions}</div>
      </li>
    );
  }
  return (
    <tr data-testid={`level-${r.code}-${r.storeCode}`}>
      <td>{tick}</td>
      <td>{r.name} <span className="text-xs text-muted-foreground">{r.code}</span></td>
      <td className="whitespace-nowrap">{storeWord(r.storeCode, t)}</td>
      <td className="whitespace-nowrap">{levelText(r.current, t("pharmacyReorder.sugg.noLevel"))}</td>
      <td className="whitespace-nowrap font-medium">{levelText(r.suggested, "")}</td>
      <td className="whitespace-nowrap">{r.usePerDay} {r.baseUom}</td>
      <td className="whitespace-nowrap">{t("pharmacyReorder.sugg.leadDays", { count: r.leadDays })}</td>
      <td className="whitespace-nowrap">
        {cls}
        {!r.classed && <span className="block text-xs text-muted-foreground">{t("pharmacyReorder.sugg.unclassed")}</span>}
      </td>
      <td className="whitespace-nowrap" data-testid="level-impact">{impact}</td>
      <td className="whitespace-nowrap">{actions}</td>
    </tr>
  );
}
