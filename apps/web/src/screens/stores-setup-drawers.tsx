import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { SubmitButton } from "../components/submit-button";
import { PAIR_RULES, executeMerge, fetchMergePreview, raiseMerge } from "../lib/item-merge-api";
import { patchItem } from "../lib/materials-api";
import {
  addCategory, addItem, addShelf, addStore, editItem, getStockItem, matchBulk, resolveRequest, setPar, storesErrorCode,
} from "../lib/stores-api";
import { CloseIcon } from "./admin-user-drawer";
import { KEPT, aliasesText, classFor, groupTree, isEquipmentGroup, parseAliases, shelfCode } from "./stores-setup-model";
import type { WireOfficeItems } from "../lib/item-merge-api";
import type {
  StoresTrackMode, WireBulkMatch, WireItemRequest, WireOverBookCard, WireStoresCategory, WireStoresItem, WireStoresPickers, WireStoresShelf,
  WireStoresStore,
} from "@hmis/contracts";
import "./admin-users.css";
import "./stores-setup.css";

/**
 * #1154 (R8) — SETUP'S DRAWERS: one record per drawer, its actions in its foot (the Users screen's `.au-drawer wide`, the
 * board's Setup aside for "+ New item"). Every write is an intent that already existed — Stores' item, group, store,
 * shelf, usual stock and new-item answers (`stores.controller.ts`), materials' item edit (name, in use) and the item
 * merge (`/pharmacy/office/item-merges`, raised for the medical superintendent's approval) — under its own permission and
 * audit write. A drawer only asks; the server decides, and its refusal is said here, where the eye is.
 */

const CLASSES = ["consumable", "consumable_dated", "stationery", "asset", "service", "reagent", "gas", "linen"] as const;

export function errorWords(t: TFunction, e: unknown): string {
  const code = storesErrorCode(e);
  if (code === "not_permitted") return t("stores.desk.noPermission");
  const body = (e as { body?: { message?: unknown } } | null)?.body;
  const fallback = typeof body?.message === "string" && code !== null ? body.message : t("stores.shelf.failed");
  return t(`stores.err.${code ?? "failed"}`, { defaultValue: fallback });
}

function Drawer({ testId, tag, title, sub, mono = false, onClose, children, foot }: {
  testId: string; tag: string; title: string; sub?: string | null; mono?: boolean; onClose: () => void; children: React.ReactNode; foot?: React.ReactNode;
}): React.ReactElement {
  const { t } = useTranslation();
  // Escape closes the drawer from anywhere on the page (no field keeps it), as Stock's drawer does.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape" && document.querySelector('[aria-modal="true"]') === null) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); };
  }, [onClose]);
  return (
    <aside className="au-drawer wide sst-drawer" data-testid={testId} aria-labelledby={`${testId}-title`}>
      <div className="dh">
        <div className="t">
          <span className="k">{tag}</span>
          <h2 id={`${testId}-title`}>{title}</h2>
          {sub !== undefined && sub !== null && sub !== "" && <span className={mono ? "sub mo" : "sub"}>{sub}</span>}
        </div>
        <button type="button" className="x" aria-label={t("stores.setup.close")} data-testid="setup-drawer-close" onClick={onClose}><CloseIcon /></button>
      </div>
      <div className="db">{children}</div>
      {foot !== undefined && <div className="df">{foot}</div>}
    </aside>
  );
}

/** A label above its box (the board: 13 px semibold over the field). */
function Field({ id, label, span = false, hint, children }: { id?: string; label: string; span?: boolean; hint?: React.ReactNode; children: React.ReactNode }): React.ReactElement {
  return (
    <div className={span ? "field span2" : "field"}>
      {id === undefined ? <span className="lbl">{label}{hint !== undefined && <> {hint}</>}</span>
        : <label className="lbl" htmlFor={id}>{label}{hint !== undefined && <> {hint}</>}</label>}
      {children}
    </div>
  );
}

function Row({ label, value, testId }: { label: string; value: React.ReactNode; testId?: string }): React.ReactElement {
  return <div className="row" data-testid={testId}><span>{label}</span><b>{value}</b></div>;
}

function GroupSelect({ id, cats, value, onChange }: { id: string; cats: readonly WireStoresCategory[]; value: string; onChange: (v: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  return (
    <select id={id} className="in" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("stores.setup.f.pickGroup")}</option>
      {groupTree(cats.filter((c) => c.active)).map(({ cat, child }) => <option key={cat.id} value={cat.id}>{child ? `↳ ${cat.name}` : cat.name}</option>)}
    </select>
  );
}

/** "How it is kept": three choices in plain words, a fourth (tagged, unit by unit) for medical equipment only. */
function Kept({ value, onChange, tagged }: { value: StoresTrackMode; onChange: (m: StoresTrackMode) => void; tagged: boolean }): React.ReactElement {
  const { t } = useTranslation();
  const options: StoresTrackMode[] = tagged || value === "tagged" ? [...KEPT, "tagged"] : [...KEPT];
  return (
    <div className="field span2">
      <span className="lbl" id="sst-kept-l">{t("stores.setup.f.kept")}</span>
      <div className="segs" role="group" aria-labelledby="sst-kept-l">
        {options.map((m) => (
          <button key={m} type="button" className="qp" aria-pressed={value === m} data-testid={`kept-${m}`} onClick={() => onChange(m)}>{t(`stores.setup.kept.${m}`)}</button>
        ))}
      </div>
    </div>
  );
}

/* ═══════════════════════════════ an item ═══════════════════════════════ */

export function ItemDrawer({ item, cats, items, may, stockStores, office, dupOf, onClose, onSaved, onOpenItem }: {
  item: WireStoresItem;
  cats: readonly WireStoresCategory[];
  items: readonly WireStoresItem[];
  /** `manage`: materials' item edit (name, in use); `merge`: the item merge; Setup itself is `stores.masters.manage`. */
  may: { manage: boolean; merge: boolean };
  /** The Stores stores (central, sub, night) when the stock read answers; null when it does not. */
  stockStores: readonly { id: string; name: string }[] | null;
  office: WireOfficeItems | undefined;
  /** The item the merge agent paired this one with ("Possible duplicates"), if any. */
  dupOf: string | null;
  onClose: () => void;
  onSaved: (said: string) => void;
  onOpenItem: (itemId: string) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [name, setName] = useState(item.name);
  const [categoryId, setCategoryId] = useState(item.categoryId ?? "");
  const [trackMode, setTrackMode] = useState<StoresTrackMode>(item.trackMode);
  const [aliases, setAliases] = useState(aliasesText(item.searchAliases));
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const nextAliases = parseAliases(aliases);
  const dirty = name.trim() !== item.name || categoryId !== (item.categoryId ?? "") || trackMode !== item.trackMode
    || aliasesText(nextAliases) !== aliasesText(item.searchAliases);
  const partner = dupOf === null ? undefined : items.find((x) => x.id === dupOf);

  const save = async (): Promise<void> => {
    setError(null);
    try {
      const patch: { categoryId?: string; trackMode?: string; searchAliases?: string[] } = {};
      if (categoryId !== (item.categoryId ?? "") && categoryId !== "") patch.categoryId = categoryId;
      if (trackMode !== item.trackMode) patch.trackMode = trackMode;
      if (aliasesText(nextAliases) !== aliasesText(item.searchAliases)) patch.searchAliases = nextAliases;
      if (Object.keys(patch).length > 0) await editItem(item.id, patch);
      if (may.manage && name.trim() !== item.name && name.trim() !== "") await patchItem(item.id, { name: name.trim() });
      onSaved(t("stores.setup.item.saved", { name: name.trim() }));
    } catch (e) { setError(errorWords(t, e)); }
  };
  const setActive = async (active: boolean): Promise<void> => {
    setError(null);
    try {
      await patchItem(item.id, { active });
      setStopping(false);
      onSaved(t(active ? "stores.setup.item.inUseAgain" : "stores.setup.item.stopped", { name: item.name }));
    } catch (e) { setError(errorWords(t, e)); }
  };

  return (
    <Drawer testId="setup-item-drawer" tag={t("stores.setup.item.tag")} title={item.name}
      sub={[item.code, item.baseUom, item.active ? null : t("stores.setup.item.notInUse")].filter((x) => x !== null).join(" · ")} mono onClose={onClose}
      foot={(
        <>
          <SubmitButton plain type="button" className="btn pri" data-testid="setup-item-save" disabled={!dirty || categoryId === ""} onClick={save}>{t("stores.setup.item.save")}</SubmitButton>
          <button type="button" className="btn" onClick={onClose}>{t("stores.setup.close")}</button>
          <span className="grow" />
          {may.manage && (item.active
            ? <button type="button" className="btn danger" data-testid="setup-item-stop" onClick={() => setStopping(true)}>{t("stores.setup.item.stop")}</button>
            : <SubmitButton plain type="button" className="btn" data-testid="setup-item-reuse" onClick={() => setActive(true)}>{t("stores.setup.item.reuse")}</SubmitButton>)}
        </>
      )}>
      {partner !== undefined && (
        <p className="like" data-testid="setup-item-dup">
          {t("stores.setup.item.looksLike", { name: partner.name })}{" "}
          <button type="button" className="link" onClick={() => onOpenItem(partner.id)}>{t("stores.setup.openIt")}</button>
        </p>
      )}
      <div className="grid2">
        <Field id="sst-i-name" label={t("stores.setup.f.name")} span>
          {may.manage ? <input id="sst-i-name" className="in" value={name} onChange={(e) => setName(e.target.value)} />
            : <span className="val">{item.name}</span>}
        </Field>
        <Field id="sst-i-group" label={t("stores.setup.f.group")}>
          <GroupSelect id="sst-i-group" cats={cats} value={categoryId} onChange={setCategoryId} />
        </Field>
        <Field label={t("stores.setup.f.unit")}><span className="val">{item.baseUom}</span></Field>
        <Kept value={trackMode} onChange={setTrackMode} tagged={categoryId !== "" && isEquipmentGroup(cats, categoryId)} />
        <Field label={t("stores.setup.f.code")}><span className="val mo">{item.code}</span></Field>
        <Field label={t("stores.setup.f.type")}><span className="val">{t(`stores.ux.class.${item.class}`, { defaultValue: item.class })}</span></Field>
        <Field id="sst-i-aliases" label={t("stores.setup.f.aliases")} span hint={<span className="hint">{t("stores.setup.f.aliasesHint")}</span>}>
          <input id="sst-i-aliases" className="in" value={aliases} onChange={(e) => setAliases(e.target.value)} />
        </Field>
      </div>
      {stopping && (
        <div className="confirm" role="group" data-testid="setup-item-stop-confirm">
          <p>{t("stores.setup.item.stopAsk", { name: item.name })}</p>
          <div className="acts">
            <SubmitButton plain type="button" className="btn danger" data-testid="setup-item-stop-yes" onClick={() => setActive(false)}>{t("stores.setup.item.stopYes")}</SubmitButton>
            <button type="button" className="btn" onClick={() => setStopping(false)}>{t("stores.setup.item.keep")}</button>
          </div>
        </div>
      )}
      {error !== null && <p role="alert" className="err" data-testid="setup-item-error">{error}</p>}
      {stockStores !== null && stockStores.length > 0 && <UsualAtStores item={item} stores={stockStores} onSaved={onSaved} />}
      {may.merge && item.active && <MergeSection item={item} items={items} office={office} dupOf={dupOf} onDone={onSaved} />}
    </Drawer>
  );
}

/** The item's usual stock at each Stores store (central, sub, night), two numbers each as Stock asks them, saved together. */
function UsualAtStores({ item, stores, onSaved }: { item: WireStoresItem; stores: readonly { id: string; name: string }[]; onSaved: (said: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const reads = useQueries({ queries: stores.map((s) => ({ queryKey: ["stores", "stock", "item", item.id, s.id], queryFn: () => getStockItem(item.id, s.id), retry: false })) });
  const [draft, setDraft] = useState<Record<string, { below: string; upTo: string }>>({});
  const [error, setError] = useState<string | null>(null);
  if (item.trackMode === "expensed") {
    return <section><h3 className="sh">{t("stores.setup.item.usual")}</h3><p className="hint" style={{ margin: 0 }}>{t("stores.stock.drawer.expensedNoUsual")}</p></section>;
  }
  const rows = stores.map((s, i) => {
    const u = reads[i]?.data?.row.usual ?? null;
    const d = draft[s.id] ?? { below: u === null ? "" : String(u.reorderBase), upTo: u === null ? "" : String(u.maxBase) };
    const b = Number(d.below);
    const m = Number(d.upTo);
    const filled = d.below !== "" && d.upTo !== "";
    const valid = filled && Number.isInteger(b) && Number.isInteger(m) && b >= 0 && m > b;
    const changed = filled && (u === null || u.reorderBase !== b || u.maxBase !== m);
    return { s, u, d, b, m, valid, changed, bad: filled && !valid, loaded: reads[i]?.data !== undefined };
  });
  const toSave = rows.filter((r) => r.changed && r.valid);
  return (
    <section data-testid="setup-item-usual">
      <h3 className="sh">{t("stores.setup.item.usual")}</h3>
      <div className="usual">
        <span className="h">{t("stores.setup.col.store")}</span><span className="h">{t("stores.stock.drawer.orderBelow")}</span><span className="h">{t("stores.stock.drawer.fillUpTo")}</span>
        {rows.map((r) => (
          <div key={r.s.id} style={{ display: "contents" }}>
            <span>{r.s.name}</span>
            <input className="in" inputMode="numeric" aria-label={`${r.s.name}: ${t("stores.stock.drawer.orderBelow")}`} disabled={!r.loaded} value={r.d.below}
              onChange={(e) => setDraft({ ...draft, [r.s.id]: { ...r.d, below: e.target.value.replace(/\D/g, "") } })} />
            <input className="in" inputMode="numeric" aria-label={`${r.s.name}: ${t("stores.stock.drawer.fillUpTo")}`} disabled={!r.loaded} value={r.d.upTo}
              onChange={(e) => setDraft({ ...draft, [r.s.id]: { ...r.d, upTo: e.target.value.replace(/\D/g, "") } })} />
          </div>
        ))}
      </div>
      {rows.some((r) => r.bad) && <p className="err" role="alert">{t("stores.stock.drawer.usualBad")}</p>}
      {error !== null && <p className="err" role="alert">{error}</p>}
      <SubmitButton plain type="button" className="btn fit" data-testid="setup-item-usual-save" disabled={toSave.length === 0 || rows.some((r) => r.bad)}
        onClick={async () => {
          setError(null);
          try {
            // The board asks two numbers; the floor under "order when below" is kept, never raised above it (Stock's rule).
            for (const r of toSave) await setPar({ shelfId: r.s.id, itemId: item.id, minBase: Math.min(r.u?.minBase ?? 0, r.b), reorderBase: r.b, maxBase: r.m });
            for (const r of toSave) void reads[rows.indexOf(r)]?.refetch();
            setDraft({});
            onSaved(t("stores.stock.drawer.saved"));
          } catch (e) { setError(errorWords(t, e)); }
        }}>
        {t("stores.stock.drawer.save")}
      </SubmitButton>
    </section>
  );
}

/**
 * "Merge into another item": the existing item merge (PHARMACY P6, `materials.items.merge`). This item is the one that
 * stops; its stock and open work move to the item that stays, once the medical superintendent approves. Not undone.
 */
function MergeSection({ item, items, office, dupOf, onDone }: {
  item: WireStoresItem; items: readonly WireStoresItem[]; office: WireOfficeItems | undefined; dupOf: string | null; onDone: (said: string) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [into, setInto] = useState(dupOf ?? "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const preview = useQuery({ queryKey: ["stores", "setup", "merge-preview", into, item.id], queryFn: () => fetchMergePreview(into, item.id), enabled: open && into !== "", retry: false });
  const flight = [...(office?.readyToMerge ?? []), ...(office?.awaitingApproval ?? [])].find((m) => m.merged.id === item.id);
  const ready = flight !== undefined && (office?.readyToMerge ?? []).some((m) => m.id === flight.id);
  const choices = items.filter((x) => x.id !== item.id && x.active && x.baseUom === item.baseUom).sort((a, b) => (a.id === dupOf ? -1 : b.id === dupOf ? 1 : a.name.localeCompare(b.name)));
  const blocking = (preview.data?.refusals ?? []).filter((r) => (PAIR_RULES as readonly string[]).includes(r.rule));

  if (flight !== undefined) {
    return (
      <section data-testid="setup-item-merge">
        <h3 className="sh">{t("stores.setup.merge.title")}</h3>
        <p className="hint" style={{ margin: 0 }}>{t(ready ? "stores.setup.merge.ready" : "stores.setup.merge.waiting", { name: flight.survivor.name })}</p>
        {error !== null && <p className="err" role="alert">{error}</p>}
        {ready && (
          <SubmitButton plain type="button" className="btn pri fit" data-testid="setup-merge-now"
            onClick={async () => { setError(null); try { await executeMerge(flight.id); onDone(t("stores.setup.merge.done", { name: flight.survivor.name })); } catch (e) { setError(errorWords(t, e)); } }}>
            {t("stores.setup.merge.now")}
          </SubmitButton>
        )}
      </section>
    );
  }
  return (
    <section data-testid="setup-item-merge">
      {!open ? (
        <button type="button" className="btn fit" data-testid="setup-merge-open" onClick={() => setOpen(true)}>{t("stores.setup.merge.open")}</button>
      ) : (
        <>
          <h3 className="sh">{t("stores.setup.merge.title")}</h3>
          <p className="hint" style={{ margin: 0 }}>{t("stores.setup.merge.what")}</p>
          <Field id="sst-merge-into" label={t("stores.setup.merge.into")}>
            <select id="sst-merge-into" className="in" value={into} onChange={(e) => setInto(e.target.value)}>
              <option value="">{t("stores.setup.merge.pick")}</option>
              {choices.map((x) => <option key={x.id} value={x.id}>{x.id === dupOf ? t("stores.setup.merge.agentPick", { name: x.name }) : `${x.name} · ${x.code}`}</option>)}
            </select>
          </Field>
          {preview.isError && <p className="err" role="alert">{errorWords(t, preview.error)}</p>}
          {(preview.data?.refusals ?? []).map((r) => <p key={`${r.rule}-${r.ref ?? ""}`} className="refusal">{r.message}</p>)}
          <Field id="sst-merge-why" label={t("stores.setup.merge.why")}>
            <input id="sst-merge-why" className="in" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          {error !== null && <p className="err" role="alert">{error}</p>}
          <div className="picks">
            <SubmitButton plain type="button" className="btn pri" data-testid="setup-merge-send"
              disabled={into === "" || reason.trim() === "" || preview.data === undefined || blocking.length > 0}
              onClick={async () => {
                setError(null);
                try {
                  await raiseMerge({ survivorItemId: into, mergedItemId: item.id, reason: reason.trim(), source: into === dupOf ? "agent" : "manual" });
                  onDone(t("stores.setup.merge.sent"));
                } catch (e) { setError(errorWords(t, e)); }
              }}>
              {t("stores.setup.merge.send")}
            </SubmitButton>
            <button type="button" className="btn" onClick={() => setOpen(false)}>{t("stores.setup.cancel")}</button>
          </div>
        </>
      )}
    </section>
  );
}

/* ═══════════════════════════════ + New item (the board's aside) ═══════════════════════════════ */

type NewItem = { name: string; categoryId: string; unit: string; trackMode: StoresTrackMode; code: string; aliases: string; klass: string };
type Touched = Partial<Record<keyof NewItem, true>>;

export function NewItemDrawer({ cats, items, ask, onClose, onCreated, onOpenItem }: {
  cats: readonly WireStoresCategory[];
  items: readonly WireStoresItem[];
  /** "Create item" from a department's ask: the item is made and the ask answered "created" in one save. */
  ask: Pick<WireItemRequest, "id" | "name"> | null;
  onClose: () => void;
  onCreated: (itemId: string, said: string) => void;
  onOpenItem: (itemId: string) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [f, setF] = useState<NewItem>({ name: ask?.name ?? "", categoryId: "", unit: "", trackMode: "shelf", code: "", aliases: "", klass: "" });
  const touched = useRef<Touched>({});
  const [match, setMatch] = useState<WireBulkMatch | null>(null);
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof NewItem>(k: K, v: NewItem[K]): void => { touched.current = { ...touched.current, [k]: true }; setF((p) => ({ ...p, [k]: v })); };

  // What was typed is read by the bulk reader's own matcher (`POST /stores/bulk/match`): an item already in the list
  // (by code, name, other name or a near spelling, `similarNames`), or a new one with a suggested group, unit, way of
  // keeping, type and code. A suggestion fills only the boxes nobody has typed in.
  const name = f.name.trim();
  useEffect(() => {
    if (name.length < 3) { setMatch(null); return undefined; }
    let live = true;
    const timer = setTimeout(() => {
      matchBulk([{ name, unit: touched.current.unit === true && f.unit.trim() !== "" ? f.unit.trim() : null }]).then((r) => {
        if (!live) return;
        const m = r.matches[0] ?? null;
        setMatch(m);
        if (m?.kind !== "new") return;
        const s = m.suggest;
        const tc = touched.current;
        setF((p) => ({
          ...p,
          categoryId: tc.categoryId === true ? p.categoryId : cats.find((c) => c.code === s.category)?.id ?? p.categoryId,
          unit: tc.unit === true ? p.unit : s.unit,
          trackMode: tc.trackMode === true ? p.trackMode : s.trackMode,
          code: tc.code === true ? p.code : s.code,
          klass: tc.klass === true ? p.klass : s.class,
        }));
      }).catch(() => { if (live) setMatch(null); });
    }, 350);
    return () => { live = false; clearTimeout(timer); };
    // Only the name drives a read; the unit is read from the ref-backed touched state at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, cats]);

  const suggested = match?.kind === "new" ? match.suggest : null;
  const known = match !== null && (match.kind === "matched" || match.kind === "likely") ? match : null;
  const groupCode = cats.find((c) => c.id === f.categoryId)?.code ?? null;
  const klass = f.klass !== "" ? f.klass : classFor(f.trackMode, groupCode);
  const ready = name !== "" && f.code.trim() !== "" && f.categoryId !== "";

  const save = async (): Promise<void> => {
    setError(null);
    try {
      const r = await addItem({
        code: f.code.trim(), name, class: klass, baseUom: f.unit.trim() === "" ? "piece" : f.unit.trim(), categoryId: f.categoryId,
        trackMode: f.trackMode, searchAliases: parseAliases(f.aliases),
      });
      if (ask !== null) await resolveRequest(ask.id, "created", r.itemId);
      onCreated(r.itemId, ask !== null ? t("stores.desk.outcome.created") : t("stores.setup.new.added", { name }));
    } catch (e) { setError(errorWords(t, e)); }
  };

  return (
    <Drawer testId="setup-new-item" tag={t("stores.setup.new.tag")} title={name === "" ? t("stores.setup.new.title") : name}
      sub={suggested !== null ? t("stores.setup.new.filled") : t("stores.setup.new.typeName")} onClose={onClose}
      foot={(
        <>
          <SubmitButton plain type="button" className="btn pri" data-testid="setup-new-save" disabled={!ready} onClick={save}>{t("stores.setup.new.save")}</SubmitButton>
          <button type="button" className="btn" onClick={onClose}>{t("stores.setup.cancel")}</button>
        </>
      )}>
      <div className="grid2">
        <Field id="sst-n-name" label={t("stores.setup.f.name")} span>
          <input id="sst-n-name" className="in" autoFocus autoComplete="off" value={f.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <Field id="sst-n-group" label={t("stores.setup.f.group")}>
          <GroupSelect id="sst-n-group" cats={cats} value={f.categoryId} onChange={(v) => set("categoryId", v)} />
        </Field>
        <Field id="sst-n-unit" label={t("stores.setup.f.unit")}>
          <input id="sst-n-unit" className="in" autoComplete="off" placeholder="piece" value={f.unit} onChange={(e) => set("unit", e.target.value)} />
        </Field>
        <Kept value={f.trackMode} onChange={(m) => set("trackMode", m)} tagged={(suggested?.trackMode === "tagged") || (f.categoryId !== "" && isEquipmentGroup(cats, f.categoryId))} />
        <Field id="sst-n-code" label={t("stores.setup.f.code")}
          hint={suggested !== null && touched.current.code !== true && f.code === suggested.code ? <span className="sugg" data-testid="setup-code-suggested">{t("stores.setup.new.suggested")}</span> : undefined}>
          <input id="sst-n-code" className="in mo" autoComplete="off" spellCheck={false} value={f.code} onChange={(e) => set("code", e.target.value)} />
        </Field>
        <Field id="sst-n-aliases" label={t("stores.setup.f.aliases")}>
          <input id="sst-n-aliases" className="in" autoComplete="off" placeholder={t("stores.setup.f.aliasesHint")} value={f.aliases} onChange={(e) => set("aliases", e.target.value)} />
        </Field>
        <Field id="sst-n-type" label={t("stores.setup.f.type")}>
          <select id="sst-n-type" className="in" value={klass} onChange={(e) => set("klass", e.target.value)}>
            {CLASSES.map((c) => <option key={c} value={c}>{t(`stores.ux.class.${c}`)}</option>)}
          </select>
        </Field>
        {known !== null && (
          <p className="like span2" data-testid="setup-new-looks-like">
            {t("stores.setup.new.looksLike", { name: known.name })}{" "}
            <button type="button" className="link" data-testid="setup-new-open-it" onClick={() => onOpenItem(known.itemId)}>{t("stores.setup.openIt")}</button>
          </p>
        )}
        <div className="field span2">
          {!copying ? (
            <button type="button" className="btn fit" data-testid="setup-new-copy" onClick={() => setCopying(true)}>{t("stores.setup.new.copy")}</button>
          ) : (
            <>
              <label className="lbl" htmlFor="sst-n-copy">{t("stores.setup.new.copy")}</label>
              <select id="sst-n-copy" className="in" value="" onChange={(e) => {
                const from = items.find((x) => x.id === e.target.value);
                if (from === undefined) return;
                touched.current = { ...touched.current, categoryId: true, unit: true, trackMode: true, klass: true };
                setF((p) => ({ ...p, categoryId: from.categoryId ?? p.categoryId, unit: from.baseUom, trackMode: from.trackMode, klass: from.class }));
                setCopying(false);
              }}>
                <option value="">{t("stores.setup.new.copyPick")}</option>
                {[...items].filter((x) => x.active).sort((a, b) => a.name.localeCompare(b.name)).map((x) => <option key={x.id} value={x.id}>{`${x.name} · ${x.code}`}</option>)}
              </select>
            </>
          )}
        </div>
      </div>
      {error !== null && <p role="alert" className="err" data-testid="setup-new-error">{error}</p>}
    </Drawer>
  );
}

/* ═══════════════════════════════ item groups ═══════════════════════════════ */

export function GroupDrawer({ cat, cats, count, onClose, onShowItems }: {
  cat: WireStoresCategory; cats: readonly WireStoresCategory[]; count: number; onClose: () => void; onShowItems: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const parent = cat.parentId === null ? null : cats.find((c) => c.id === cat.parentId) ?? null;
  return (
    <Drawer testId="setup-group-drawer" tag={t("stores.setup.group.tag")} title={cat.name} sub={cat.code} mono onClose={onClose}
      foot={(
        <>
          <button type="button" className="btn pri" data-testid="setup-group-items" onClick={onShowItems}>{t("stores.setup.group.showItems", { count })}</button>
          <button type="button" className="btn" onClick={onClose}>{t("stores.setup.close")}</button>
        </>
      )}>
      <section>
        <Row label={t("stores.setup.f.code")} value={cat.code} />
        <Row label={t("stores.setup.f.name")} value={cat.name} />
        <Row label={t("stores.setup.f.nameHi")} value={cat.nameHi ?? "—"} />
        <Row label={t("stores.setup.f.parent")} value={parent?.name ?? t("stores.setup.f.topLevel")} />
        <Row label={t("stores.setup.group.items")} value={String(count)} />
      </section>
    </Drawer>
  );
}

export function NewGroupDrawer({ cats, onClose, onCreated }: { cats: readonly WireStoresCategory[]; onClose: () => void; onCreated: (said: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const [f, setF] = useState({ code: "", name: "", nameHi: "", parentId: "" });
  const [error, setError] = useState<string | null>(null);
  const tops = cats.filter((c) => c.parentId === null && c.active).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Drawer testId="setup-new-group" tag={t("stores.setup.group.newTag")} title={f.name.trim() === "" ? t("stores.setup.group.newTitle") : f.name.trim()} onClose={onClose}
      foot={(
        <>
          <SubmitButton plain type="button" className="btn pri" data-testid="setup-group-save" disabled={f.code.trim() === "" || f.name.trim() === ""}
            onClick={async () => {
              setError(null);
              try {
                await addCategory({ code: f.code.trim(), name: f.name.trim(), nameHi: f.nameHi.trim() || null, parentId: f.parentId || null });
                onCreated(t("stores.setup.group.added", { name: f.name.trim() }));
              } catch (e) { setError(errorWords(t, e)); }
            }}>
            {t("stores.setup.group.save")}
          </SubmitButton>
          <button type="button" className="btn" onClick={onClose}>{t("stores.setup.cancel")}</button>
        </>
      )}>
      <div className="grid2">
        <Field id="sst-g-name" label={t("stores.setup.f.name")} span>
          <input id="sst-g-name" className="in" autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field id="sst-g-code" label={t("stores.setup.f.code")}>
          <input id="sst-g-code" className="in mo" spellCheck={false} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} />
        </Field>
        <Field id="sst-g-hi" label={t("stores.setup.f.nameHi")}>
          <input id="sst-g-hi" className="in" value={f.nameHi} onChange={(e) => setF({ ...f, nameHi: e.target.value })} />
        </Field>
        <Field id="sst-g-parent" label={t("stores.setup.f.parent")} span>
          <select id="sst-g-parent" className="in" value={f.parentId} onChange={(e) => setF({ ...f, parentId: e.target.value })}>
            <option value="">{t("stores.setup.f.topLevel")}</option>
            {tops.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
      </div>
      {error !== null && <p role="alert" className="err">{error}</p>}
    </Drawer>
  );
}

/* ═══════════════════════════════ stores ═══════════════════════════════ */

export const keeperWords = (t: TFunction, roles: readonly string[]): string =>
  roles.length === 0 ? "—" : roles.map((r) => {
    const plain = r.replace(/_/g, " ");
    return t(`stores.ux.role.${r}`, { defaultValue: plain.charAt(0).toUpperCase() + plain.slice(1) });
  }).join(", ");

export function StoreDrawer({ store, stores, onClose }: { store: WireStoresStore; stores: readonly WireStoresStore[]; onClose: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const from = store.suppliedBy === null ? null : stores.find((s) => s.id === store.suppliedBy)?.name ?? null;
  return (
    <Drawer testId="setup-store-drawer" tag={t("stores.setup.store.tag")} title={store.name} sub={store.code} mono onClose={onClose}
      foot={(
        <>
          <Link to="/stores/stock" className="btn pri" data-testid="setup-store-stock">{t("stores.setup.store.stock")}</Link>
          <Link to="/stores/bulk" className="btn" data-testid="setup-store-opening">{t("stores.setup.store.opening")}</Link>
        </>
      )}>
      <section>
        <Row label={t("stores.setup.f.kind")} value={t(`stores.desk.kind.${store.kind}`)} />
        <Row label={t("stores.setup.f.keepers")} value={keeperWords(t, store.custodianRoles)} testId="setup-store-keepers" />
        <Row label={t("stores.setup.f.suppliedBy")} value={from ?? "—"} />
      </section>
      <p className="hint" style={{ margin: 0 }}>{t("stores.setup.store.keepersHint")}</p>
    </Drawer>
  );
}

export function NewStoreDrawer({ onClose, onCreated }: { onClose: () => void; onCreated: (said: string) => void }): React.ReactElement {
  const { t } = useTranslation();
  const [f, setF] = useState<{ code: string; name: string; kind: "central" | "sub" | "night" }>({ code: "", name: "", kind: "sub" });
  const [error, setError] = useState<string | null>(null);
  return (
    <Drawer testId="setup-new-store" tag={t("stores.setup.store.newTag")} title={f.name.trim() === "" ? t("stores.setup.store.newTitle") : f.name.trim()} onClose={onClose}
      foot={(
        <>
          <SubmitButton plain type="button" className="btn pri" data-testid="setup-store-save" disabled={f.code.trim() === "" || f.name.trim() === ""}
            onClick={async () => {
              setError(null);
              try { await addStore({ code: f.code.trim(), name: f.name.trim(), kind: f.kind }); onCreated(t("stores.setup.store.added", { name: f.name.trim() })); } catch (e) { setError(errorWords(t, e)); }
            }}>
            {t("stores.setup.store.save")}
          </SubmitButton>
          <button type="button" className="btn" onClick={onClose}>{t("stores.setup.cancel")}</button>
        </>
      )}>
      <div className="grid2">
        <Field id="sst-s-name" label={t("stores.setup.f.name")} span>
          <input id="sst-s-name" className="in" autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field id="sst-s-code" label={t("stores.setup.f.code")}>
          <input id="sst-s-code" className="in mo" spellCheck={false} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} />
        </Field>
        <div className="field span2">
          <span className="lbl" id="sst-s-kind">{t("stores.setup.f.kind")}</span>
          <div className="segs" role="group" aria-labelledby="sst-s-kind">
            {(["central", "sub", "night"] as const).map((k) => (
              <button key={k} type="button" className="qp" aria-pressed={f.kind === k} data-testid={`store-kind-${k}`} onClick={() => setF({ ...f, kind: k })}>{t(`stores.desk.kind.${k}`)}</button>
            ))}
          </div>
          <span className="hint">{t(`stores.setup.store.kindHint.${f.kind}`)}</span>
        </div>
      </div>
      {error !== null && <p role="alert" className="err">{error}</p>}
    </Drawer>
  );
}

/* ═══════════════════════════════ department shelves ═══════════════════════════════ */

export function ShelfDrawer({ shelf, stores, cards, onClose, onUsual }: {
  shelf: WireStoresShelf; stores: readonly WireStoresStore[]; cards: readonly WireOverBookCard[]; onClose: () => void; onUsual: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const from = shelf.suppliedBy === null ? null : stores.find((s) => s.id === shelf.suppliedBy)?.name ?? null;
  const mine = cards.filter((c) => c.shelfId === shelf.id);
  return (
    <Drawer testId="setup-shelf-drawer" tag={t("stores.setup.shelf.tag")} title={shelf.departmentName ?? shelf.name} sub={[shelf.code, shelf.floorName].filter((x) => x !== null && x !== "").join(" · ")} mono onClose={onClose}
      foot={(
        <>
          <Link to="/stores/shelf/$shelfId" params={{ shelfId: shelf.id }} className="btn pri" data-testid="setup-shelf-open">{t("stores.setup.shelf.open")}</Link>
          <button type="button" className="btn" data-testid="setup-shelf-usual" onClick={onUsual}>{t("stores.setup.shelf.usual")}</button>
        </>
      )}>
      <section>
        <Row label={t("stores.setup.f.department")} value={shelf.departmentName ?? "—"} />
        <Row label={t("stores.setup.f.floor")} value={shelf.floorName ?? "—"} />
        <Row label={t("stores.setup.f.suppliedBy")} value={from ?? "—"} />
        <Row label={t("stores.setup.f.code")} value={shelf.code} />
      </section>
      {mine.length > 0 && (
        <section data-testid="stores-over-book">
          <h3 className="sh">{t("stores.desk.overBook")}</h3>
          {mine.map((c) => (
            <div key={c.cardId} className="like">
              <span>{c.lines.map((l) => `${l.name} ${String(l.book)} → ${String(l.counted)}`).join(", ")}</span>{" "}
              <Link to="/stores/shelf/$shelfId" params={{ shelfId: c.shelfId }} search={{ check: 1 }}>{t("stores.ux.openCheck")}</Link>
            </div>
          ))}
        </section>
      )}
    </Drawer>
  );
}

export function NewShelfDrawer({ pick, stores, onClose, onCreated }: {
  pick: WireStoresPickers | undefined; stores: readonly WireStoresStore[]; onClose: () => void; onCreated: (said: string) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const central = stores.find((s) => s.kind === "central")?.id ?? "";
  const [f, setF] = useState({ departmentId: "", floorId: "", suppliedBy: central, code: "", name: "" });
  const [touched, setTouched] = useState<{ code?: true; name?: true }>({});
  const [error, setError] = useState<string | null>(null);
  const dept = pick?.departments.find((d) => d.id === f.departmentId);
  const floor = pick?.floors.find((x) => x.id === f.floorId);
  // The code and the name are made from the department and the floor until somebody types their own.
  const code = touched.code === true ? f.code : shelfCode(dept?.code, floor?.code);
  const name = touched.name === true ? f.name : dept === undefined ? "" : t("stores.setup.shelf.nameOf", { dept: dept.name });
  const supplied = f.suppliedBy !== "" ? f.suppliedBy : central;
  return (
    <Drawer testId="setup-new-shelf" tag={t("stores.setup.shelf.newTag")} title={name === "" ? t("stores.setup.shelf.newTitle") : name} onClose={onClose}
      foot={(
        <>
          <SubmitButton plain type="button" className="btn pri" data-testid="setup-shelf-save"
            disabled={f.departmentId === "" || f.floorId === "" || supplied === "" || code.trim() === "" || name.trim() === ""}
            onClick={async () => {
              setError(null);
              try {
                await addShelf({ code: code.trim(), name: name.trim(), floorId: f.floorId, departmentId: f.departmentId, suppliedBy: supplied });
                onCreated(t("stores.setup.shelf.added", { name: name.trim() }));
              } catch (e) { setError(errorWords(t, e)); }
            }}>
            {t("stores.setup.shelf.save")}
          </SubmitButton>
          <button type="button" className="btn" onClick={onClose}>{t("stores.setup.cancel")}</button>
        </>
      )}>
      <div className="grid2">
        <Field id="sst-h-dept" label={t("stores.setup.f.department")} span>
          <select id="sst-h-dept" className="in" value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}>
            <option value="">{t("stores.setup.f.pickDepartment")}</option>
            {(pick?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </Field>
        <Field id="sst-h-floor" label={t("stores.setup.f.floor")}>
          <select id="sst-h-floor" className="in" value={f.floorId} onChange={(e) => setF({ ...f, floorId: e.target.value })}>
            <option value="">{t("stores.setup.f.pickFloor")}</option>
            {(pick?.floors ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </Field>
        <Field id="sst-h-from" label={t("stores.setup.f.suppliedBy")}>
          <select id="sst-h-from" className="in" value={supplied} onChange={(e) => setF({ ...f, suppliedBy: e.target.value })}>
            <option value="">{t("stores.setup.f.pickStore")}</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field id="sst-h-code" label={t("stores.setup.f.code")} hint={touched.code !== true && code !== "" ? <span className="sugg">{t("stores.setup.new.suggested")}</span> : undefined}>
          <input id="sst-h-code" className="in mo" spellCheck={false} value={code} onChange={(e) => { setTouched({ ...touched, code: true }); setF({ ...f, code: e.target.value.toUpperCase() }); }} />
        </Field>
        <Field id="sst-h-name" label={t("stores.setup.f.name")}>
          <input id="sst-h-name" className="in" value={name} onChange={(e) => { setTouched({ ...touched, name: true }); setF({ ...f, name: e.target.value }); }} />
        </Field>
      </div>
      {error !== null && <p role="alert" className="err">{error}</p>}
    </Drawer>
  );
}

/* ═══════════════════════════════ a department's new item ask ═══════════════════════════════ */

export function AskDrawer({ ask, items, onClose, onCreate, onDone }: {
  ask: WireItemRequest; items: readonly WireStoresItem[]; onClose: () => void; onCreate: () => void; onDone: (said: string) => void;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  const [chosen, setChosen] = useState(ask.similar[0]?.itemId ?? "");
  const [error, setError] = useState<string | null>(null);
  return (
    <Drawer testId="setup-ask-drawer" tag={t("stores.setup.ask.tag")} title={ask.name} sub={[ask.requestedByName, ask.departmentName].filter((x) => x !== null && x !== undefined && x !== "").join(" · ")} onClose={onClose}
      foot={(
        <>
          <button type="button" className="btn pri" data-testid="setup-ask-create" onClick={onCreate}>{t("stores.setup.ask.create")}</button>
          <SubmitButton plain type="button" className="btn" data-testid="setup-ask-point" disabled={chosen === ""}
            onClick={async () => {
              setError(null);
              try { await resolveRequest(ask.id, "use_existing", chosen); onDone(t("stores.desk.outcome.use_existing")); } catch (e) { setError(errorWords(t, e)); }
            }}>
            {t("stores.setup.ask.point")}
          </SubmitButton>
        </>
      )}>
      <section>
        <Row label={t("stores.setup.ask.what")} value={ask.name} />
        {ask.note !== null && ask.note !== "" && <Row label={t("stores.setup.ask.note")} value={ask.note} />}
        <Row label={t("stores.setup.ask.who")} value={ask.requestedByName ?? "—"} />
        <Row label={t("stores.setup.f.department")} value={ask.departmentName ?? "—"} />
        <Row label={t("stores.setup.ask.when")} value={askedWhen(ask.createdAt, i18n.language)} />
      </section>
      <section>
        <h3 className="sh">{t("stores.setup.ask.existing")}</h3>
        {ask.similar.length > 0 && (
          <div className="picks" role="group" aria-label={t("stores.setup.ask.similar")}>
            {ask.similar.map((s) => <button key={s.itemId} type="button" className="qp" aria-pressed={chosen === s.itemId} onClick={() => setChosen(s.itemId)}>{s.name}</button>)}
          </div>
        )}
        <Field id="sst-a-item" label={t("stores.setup.ask.pick")}>
          <select id="sst-a-item" className="in" value={chosen} onChange={(e) => setChosen(e.target.value)}>
            <option value="">{t("stores.setup.ask.pickNone")}</option>
            {[...items].filter((x) => x.active).sort((a, b) => a.name.localeCompare(b.name)).map((x) => <option key={x.id} value={x.id}>{`${x.name} · ${x.code}`}</option>)}
          </select>
        </Field>
      </section>
      {error !== null && <p role="alert" className="err">{error}</p>}
    </Drawer>
  );
}

export function askedWhen(at: string, lang: string): string {
  const loc = lang.startsWith("hi") ? "hi-IN" : "en-IN";
  return new Date(at).toLocaleString(loc, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
}
