import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { StoresEmpty, StoresTitleRow } from "../components/stores/stores-guide";
import { withStoresDock } from "../components/stores/stores-screen";
import { SubmitButton } from "../components/submit-button";
import { ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  assetById, assetLabel, assetLookup, closeRound, condemnationsToSign, getRound, myAssets, objectCondemnation, scanRound, signCondemnation, startRound, tagLine,
  tagLines, tagUnits, verificationRounds,
} from "../lib/assets-api";
import { printDocumentHere, readPrintSetting } from "../lib/browser-print";
import { myShelves, storesErrorCode } from "../lib/stores-api";
import { ForeignPassport, Passport } from "./stores-asset-passport";
import {
  CondPill, Notice, Offline, ScanBox, StatusPill, TagNo, askOf, assetDay, dueTone, istDay, money, useRefusal,
} from "./stores-assets-kit";
import type { Said } from "./stores-assets-kit";
import "../styles/paper-pine.css";
import "./desk-one/desk-one.css";
import "./stores-assets.css";
import type { WireAssetLookup, WireAssetRegisterRow, WireCondemnation, WireTagLine, WireVerificationRound } from "@hmis/contracts";

/**
 * #1154 (phase 2, slice R9) — THE ASSETS PHONE PAGES in the board's Shelf.dc.html look (one column, 14 px gutters, white
 * cards on paper, a name always wraps, one state pill and one act per row, 44 px targets; centred at 760 px on a desk):
 *
 * - `/stores/asset` — the passport a scan opens (`?code=` / `?unit=`; F8's asset tag lands here): the camera and the typed
 *   last four, then the same passport as the desk's drawer. Before a scan: units waiting for this person to accept,
 *   and the department's own units (All · Due · Out, with counts).
 * - `/stores/assets/round` — the verification round, phone first: the place and "Seen n of m", Scan next, what is not yet
 *   seen and what is seen, and Finish with the not-seen list explained. Opened without a round it lists the open
 *   rounds (and lets whoever may start one), never a dead end.
 * - `/stores/assets/tag` — Tag new units: which delivery (item), where it stands (place), how many, the serials one per
 *   line (a barcode scanner types them), and Tag and print the QR labels.
 * - `/stores/condemn` — Scrap: the committee's phone, each proposal to sign or object to.
 *
 * Every act is the S4 intent it was, asked of the server under its own grant.
 */

function Head({ screen, title, sub, tour }: { screen: "asset" | "round" | "tag" | "scrap"; title: string; sub?: string; tour?: string }): React.ReactElement {
  return (
    <StoresTitleRow screen={screen} tour={tour}>
      <div className="sap-head"><h1>{title}</h1>{sub !== undefined && sub !== "" && <span className="sap-sub">{sub}</span>}</div>
    </StoresTitleRow>
  );
}
function useLang(): string { const { i18n } = useTranslation(); return i18n.language.startsWith("hi") ? "hi" : "en"; }
function Loading(): React.ReactElement {
  const { t } = useTranslation();
  return <div className="sap-card pad" aria-busy="true"><span className="dim">{t("stores.requests.loading")}</span></div>;
}

/* ═══════════════════════════════ /stores/asset — the passport a scan opens ═══════════════════════════════ */

export const StoresAssetPassport = withStoresDock(function StoresAssetPassport(): React.ReactElement {
  const { t } = useTranslation();
  const lang = useLang();
  const search = useSearch({ strict: false }) as { code?: string; unit?: string };
  const refusal = useRefusal();
  const [found, setFound] = useState<WireAssetLookup | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const [refused, setRefused] = useState<string[] | null>(null);

  const load = (p: Promise<WireAssetLookup>): void => {
    setSaid(null);
    setRefused(null);
    setBusy(true);
    p.then(setFound).catch((e: unknown) => {
      setFound(null);
      if (storesErrorCode(e) === "not_permitted") setRefused(askOf(e));
      else setSaid({ text: refusal(e), ok: false });
    }).finally(() => setBusy(false));
  };
  useEffect(() => {
    if (search.unit !== undefined) load(assetById(search.unit));
    else if (search.code !== undefined) load(assetLookup(search.code));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.unit, search.code]);

  return (
    // #1114 D19 (locked): no sideways scroll on a phone, written on the page itself.
    <div data-testid="stores-asset" className="pp sap stores-ui" data-lang={lang} style={{ maxWidth: "100%", overflowX: "hidden" }}>
      <Offline />
      <Head screen="asset" title={t("stores.asset.passportTitle")} sub={found === null ? t("stores.asset.passportSub") : undefined} />
      <Notice n={said} />
      {busy ? <Loading />
        : found?.access === "full" ? <Passport p={found} variant="page" onChange={setFound} onAnother={() => setFound(null)} />
        : found?.access === "foreign" ? <ForeignPassport p={found} onDone={() => setFound(null)} />
        : found?.access === "choose" ? (
          <section className="sap-section" data-testid="asset-choose">
            <h2>{t("stores.assets.choose")}</h2>
            <div className="sap-card">
              {found.matches.map((m) => (
                <button key={m.unitId} type="button" className="sap-row" onClick={() => load(assetById(m.unitId))}>
                  <span className="main"><span className="nm">{m.name}</span><span className="meta"><TagNo tagNo={m.tagNo} /><span>{m.place}</span></span></span>
                </button>
              ))}
            </div>
          </section>
        ) : (
          <>
            {refused !== null && (
              <p data-testid="asset-refused" className="sa-note no">
                {refused.length > 0 ? t("stores.assets.notYourDept", { names: refused.join(", ") }) : t("stores.assets.notYourDeptPlain")}
              </p>
            )}
            <div className="sap-card pad"><ScanBox onCode={(c) => load(assetLookup(c))} /></div>
            <DepartmentAssets lang={lang} onOpen={(id) => load(assetById(id))} />
          </>
        )}
    </div>
  );
});

/** The department's own units (All · Due · Out, with counts), and any unit waiting for this person to accept. */
function DepartmentAssets({ onOpen, lang }: { onOpen: (unitId: string) => void; lang: string }): React.ReactElement {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "assets", "mine"], queryFn: myAssets, retry: false });
  const [chip, setChip] = useState<"all" | "due" | "out">("all");
  const all = q.data?.rows ?? [];
  const inChip = (c: "all" | "due" | "out", r: WireAssetRegisterRow): boolean => c === "all"
    || (c === "due" && r.next !== null && r.next.word !== "ok")
    || (c === "out" && (r.status === "out_repair" || r.status === "overdue" || r.status === "on_its_way"));
  const rows = all.filter((r) => inChip(chip, r));
  const toAccept = q.data?.toAccept ?? [];
  void lang;
  return (
    <>
      {toAccept.map((r) => (
        <div key={r.unitId} className="sap-gold" data-testid={`asset-accept-${r.unitId}`}>
          <span className="main"><span className="t">{t("stores.assets.toAccept")}</span><span className="s">{`${r.name} · ${r.last4}`}</span></span>
          <button type="button" className="sa-btn pri" onClick={() => onOpen(r.unitId)}>{t("stores.assets.accept")}</button>
        </div>
      ))}
      <section className="sap-section" data-testid="asset-mine">
        <h2>{t("stores.assets.mine")}</h2>
        <div className="sap-chips" role="group" aria-label={t("stores.assets.mine")}>
          {(["all", "due", "out"] as const).map((c) => {
            const n = all.filter((r) => inChip(c, r)).length;
            return (
              <button key={c} type="button" className={`sap-chip${c !== "all" && n > 0 && chip !== c ? " gd" : ""}`} aria-pressed={chip === c} onClick={() => setChip(c)}>
                {t(`stores.assets.chip.${c}`)}<b>{n}</b>
              </button>
            );
          })}
        </div>
        {q.data === undefined && !q.isError ? <Loading />
          : q.isError ? <p className="sa-note no">{t(q.error instanceof ApiError ? "stores.err.failed" : "stores.ticket.offline")}</p>
          : rows.length === 0 ? <StoresEmpty text={t("stores.assets.empty")} hint={t("stores.assets.emptyHint")} />
          : (
            <div className="sap-card">
              {rows.map((r) => {
                const due = r.next !== null && r.next.word !== "ok" ? r.next : null;
                return (
                  <button key={r.unitId} type="button" className="sap-row" data-testid={`asset-row-${r.unitId}`} onClick={() => onOpen(r.unitId)}>
                    <span className="main">
                      <span className="nm">{r.name}</span>
                      <span className="meta"><TagNo tagNo={r.tagNo} /><span>{r.place}</span></span>
                    </span>
                    {due !== null ? <span className={`sa-pill ${dueTone(due.word)}`}>{t(`stores.asset.due.${due.what}.${due.word === "overdue" ? "overdue" : "soon"}`)}</span> : <StatusPill status={r.status} />}
                  </button>
                );
              })}
            </div>
          )}
      </section>
    </>
  );
}

/* ═══════════════════════════════ /stores/assets/round — the verification round ═══════════════════════════════ */

export const StoresVerificationRound = withStoresDock(function StoresVerificationRound(): React.ReactElement {
  const search = useSearch({ strict: false }) as { roundId?: string };
  return search.roundId === undefined ? <RoundsToPick /> : <Round roundId={search.roundId} />;
});

/** Opened without a round (audit fix F3): the open rounds to carry on, a department to start one for, never a dead end. */
function RoundsToPick(): React.ReactElement {
  const { t } = useTranslation();
  const lang = useLang();
  const navigate = useNavigate();
  const refusal = useRefusal();
  const { can } = useAuth();
  const q = useQuery({ queryKey: ["stores", "assets", "verification"], queryFn: verificationRounds, retry: false });
  const [dept, setDept] = useState("");
  const [said, setSaid] = useState<Said>(null);
  const rounds = q.data?.rounds ?? [];
  const openRounds = rounds.filter((r) => r.closedAt === null);
  const closed = rounds.filter((r) => r.closedAt !== null).slice(0, 5);
  const depts = q.data?.departments ?? [];
  return (
    <div data-testid="stores-round" className="pp sap stores-ui" data-lang={lang}>
      <Head screen="round" title={t("stores.assets.roundTitle")} sub={t("stores.asset.roundWhat")} tour="round-title" />
      {q.isError ? <p className="sa-note no">{refusal(q.error)}</p> : q.data === undefined ? <Loading /> : (
        <>
          <section className="sap-section" data-testid="rounds-open">
            <h2>{t("stores.asset.openRounds")}<span className="n">{openRounds.length}</span></h2>
            {openRounds.length === 0 ? (
              <StoresEmpty testId="rounds-empty" text={t("stores.asset.noOpenRound")} hint={t(depts.length > 0 ? "stores.asset.noOpenRoundHint" : "stores.asset.noOpenRoundHintReader")}
                action={depts.length === 0 && can("stores.assets.read") ? <Link to="/stores/assets" className="gd-empty-act">{t("nav.storesAssets")}</Link> : undefined} />
            ) : (
              <div className="sap-card">
                {openRounds.map((r) => (
                  <div key={r.roundId} className="sap-row">
                    <span className="main"><span className="nm">{r.department.name}</span>
                      <span className="meta"><span>{t("stores.asset.startedOn", { day: assetDay(istDay(r.startedAt), lang) })}</span><span>{t("stores.assets.seenOf", { seen: r.seen, expected: r.expected })}</span></span></span>
                    <Link to="/stores/assets/round" search={{ roundId: r.roundId }} className="sa-btn pri">{t("stores.asset.carryOn")}</Link>
                  </div>
                ))}
              </div>
            )}
          </section>
          {depts.length > 0 && (
            <section className="sap-card pad" data-testid="round-start-card">
              <label className="sa-field">
                <span>{t("stores.assets.department")}</span>
                <select aria-label={t("stores.assets.department")} value={dept} onChange={(e) => setDept(e.target.value)}>
                  <option value="">{t("stores.asset.pickDepartment")}</option>
                  {depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
                <span className="hint">{t("stores.asset.roundHint")}</span>
              </label>
              <Notice n={said} />
              <SubmitButton plain className="sap-big" disabled={dept === ""} onClick={async () => {
                try { const r = await startRound(dept); await navigate({ to: "/stores/assets/round", search: { roundId: r.roundId } }); } catch (e) { setSaid({ text: refusal(e), ok: false }); }
              }}>{t("stores.asset.startGo")}</SubmitButton>
            </section>
          )}
          {closed.length > 0 && (
            <section className="sap-section">
              <h2>{t("stores.asset.lastRounds")}</h2>
              <div className="sap-card">
                {closed.map((r) => (
                  <Link key={r.roundId} to="/stores/assets/round" search={{ roundId: r.roundId }} className="sap-row" style={{ color: "inherit", textDecoration: "none" }}>
                    <span className="main"><span className="nm">{r.department.name}</span>
                      <span className="meta"><span>{t("stores.asset.finishedOn", { day: assetDay(istDay(r.closedAt!), lang) })}</span><span>{t("stores.assets.seenOf", { seen: r.seen, expected: r.expected })}</span></span></span>
                    <span className={`sa-pill ${r.notSeen.length > 0 ? "rd" : "gr"}`}>{t("stores.asset.notSeenN", { count: r.notSeen.length })}</span>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function Round({ roundId }: { roundId: string }): React.ReactElement {
  const { t } = useTranslation();
  const lang = useLang();
  const refusal = useRefusal();
  const qc = useQueryClient();
  const [round, setRound] = useState<WireVerificationRound | null>(null);
  const [shelfId, setShelfId] = useState("");
  const [said, setSaid] = useState<Said>(null);
  const [finishing, setFinishing] = useState(false);
  const shelves = useQuery({ queryKey: ["stores", "my-shelves"], queryFn: myShelves, retry: false });
  useEffect(() => { getRound(roundId).then(setRound).catch((e: unknown) => setSaid({ text: refusal(e), ok: false })); }, [roundId]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = (shelves.data?.shelves ?? []).filter((s) => round === null || s.departmentId === round.department.id);
  const at = shelfId !== "" ? shelfId : mine.length === 1 ? mine[0]!.id : "";
  if (round === null) {
    return (
      <div data-testid="stores-round" className="pp sap stores-ui" data-lang={lang}>
        <Offline />
        <Head screen="round" title={t("stores.assets.roundTitle")} />
        <Notice n={said} />
        {said === null ? <Loading /> : <Link to="/stores/assets/round" className="sa-btn">{t("stores.asset.allRounds")}</Link>}
      </div>
    );
  }
  const closed = round.closedAt !== null;
  const pct = round.expected === 0 ? 0 : Math.round((100 * round.seen) / round.expected);
  const seenUnits = round.seenUnits ?? [];
  return (
    <div data-testid="stores-round" className="pp sap stores-ui" data-lang={lang}>
      <Offline />
      <Head screen="round" title={t("stores.assets.roundTitle")} tour="round-title"
        sub={`${round.department.name} · ${t(closed ? "stores.asset.finishedOn" : "stores.asset.startedOn", { day: assetDay(istDay(closed ? round.closedAt! : round.startedAt), lang) })}`} />
      <section className="sap-card pad" data-testid="round-progress">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
          <strong>{t("stores.assets.seenOf", { seen: round.seen, expected: round.expected })}</strong>
          <span className={`sa-pill ${closed ? (round.notSeen.length > 0 ? "rd" : "gr") : ""}`}>{t(closed ? "stores.asset.roundFinished" : "stores.asset.roundOpen")}</span>
        </div>
        <div className="sap-progress" aria-hidden="true"><i style={{ width: `${String(pct)}%` }} /></div>
      </section>
      <Notice n={said} />
      {!closed && (
        <section className="sap-card pad">
          {mine.length > 1 && (
            <label className="sa-field">
              <span>{t("stores.assets.atShelf")}</span>
              <select aria-label={t("stores.assets.atShelf")} value={shelfId} onChange={(e) => setShelfId(e.target.value)}>
                <option value="">{t("stores.asset.pickShelf")}</option>
                {mine.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          )}
          {at !== "" ? (
            <ScanBox label={t("stores.asset.scanNext")} onCode={(c) => scanRound(round.roundId, c, at).then((r) => { setRound(r); setSaid(null); }).catch((e: unknown) => setSaid({ text: refusal(e), ok: false }))} />
          ) : mine.length === 0 && shelves.data !== undefined ? <p className="sap-explain">{t("stores.asset.noShelfHere")}</p> : null}
        </section>
      )}
      {closed && (
        <div className="sap-gold" data-testid="round-explain">
          <span className="main">
            <span className="t">{t("stores.asset.finishedNotSeen", { count: round.notSeen.length })}</span>
            <span className="s">{t(round.notSeen.length > 0 ? "stores.asset.notSeenExplain" : "stores.asset.allSeen")}</span>
          </span>
        </div>
      )}
      <UnitList testId="round-not-seen" title={t(closed ? "stores.assets.notSeen" : "stores.asset.notYetSeen")} units={round.notSeen} pill={{ text: t(closed ? "stores.assets.notSeen" : "stores.asset.notYet"), tone: closed ? "rd" : "" }} />
      <UnitList testId="round-wrong-place" title={t("stores.assets.wrongPlace")} units={round.wrongPlace.map((u) => ({ ...u, place: t("stores.assets.seenAt", { place: u.seenAt }) }))} pill={{ text: t("stores.assets.wrongPlace"), tone: "gd" }} hideEmpty />
      <UnitList testId="round-seen" title={t("stores.asset.seen")} units={seenUnits} pill={{ text: t("stores.asset.seenWord"), tone: "gr" }} hideEmpty={closed} />
      {!closed && (
        finishing ? (
          <section className="sap-card pad" data-testid="round-finish">
            <p style={{ margin: 0 }}>{t("stores.asset.finishAsk", { count: round.notSeen.length })}</p>
            <p className="sap-explain">{t("stores.asset.notSeenExplain")}</p>
            <div className="sa-acts">
              <SubmitButton plain className="sa-btn pri" onClick={async () => {
                try {
                  const r = await closeRound(round.roundId);
                  setRound(r); setFinishing(false); setSaid({ text: t("stores.assets.roundClosed"), ok: true });
                  void qc.invalidateQueries({ queryKey: ["stores", "assets"] });
                } catch (e) { setSaid({ text: refusal(e), ok: false }); }
              }}>{t("stores.asset.finishYes")}</SubmitButton>
              <button type="button" className="sa-btn" onClick={() => setFinishing(false)}>{t("stores.asset.keepScanning")}</button>
            </div>
          </section>
        ) : <button type="button" className="sap-big" data-testid="round-finish-start" onClick={() => setFinishing(true)}>{t("stores.asset.finish")}</button>
      )}
      {closed && <Link to="/stores/assets/round" className="sa-quiet">{t("stores.asset.allRounds")}</Link>}
    </div>
  );
}

function UnitList({ testId, title, units, pill, hideEmpty = false }: {
  testId: string; title: string; units: { unitId: string; tagNo: string; name: string; place: string }[]; pill: { text: string; tone: string }; hideEmpty?: boolean;
}): React.ReactElement | null {
  const { t } = useTranslation();
  if (hideEmpty && units.length === 0) return null;
  return (
    <section className="sap-section" data-testid={testId}>
      <h2>{title}<span className="n">{units.length}</span></h2>
      {units.length === 0 ? <p className="sap-explain">{t("stores.asset.noneHere")}</p> : (
        <div className="sap-card">
          {units.map((u) => (
            <div key={u.unitId} className="sap-row">
              <span className="main"><span className="nm">{u.name}</span><span className="meta"><TagNo tagNo={u.tagNo} /><span>{u.place}</span></span></span>
              <span className={`sa-pill ${pill.tone}`}>{pill.text}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ═══════════════════════════════ /stores/assets/tag — Tag new units ═══════════════════════════════ */

export const StoresTagUnits = withStoresDock(function StoresTagUnits(): React.ReactElement {
  const { t } = useTranslation();
  const lang = useLang();
  const { can } = useAuth();
  const search = useSearch({ strict: false }) as { grnLineId?: string };
  const lines = useQuery({ queryKey: ["stores", "assets", "grns"], queryFn: tagLines, retry: false });
  const one = useQuery({ queryKey: ["stores", "assets", "grn-line", search.grnLineId], queryFn: () => tagLine(search.grnLineId!), retry: false, enabled: search.grnLineId !== undefined });
  const all: WireTagLine[] = [...(one.data != null && one.data.tagged < one.data.qty ? [one.data] : []), ...(lines.data?.lines ?? []).filter((l) => l.grnLineId !== one.data?.grnLineId)];
  return (
    <div data-testid="stores-tag-units" className="pp sap stores-ui" data-lang={lang}>
      <Offline />
      <Head screen="tag" title={t("stores.asset.tagNew")} sub={t("stores.asset.tagSub")} tour="tag-title" />
      {lines.isLoading || (search.grnLineId !== undefined && one.isLoading) ? <Loading />
        : lines.isError && all.length === 0 ? <p className="sa-note no">{t(storesErrorCode(lines.error) === "not_permitted" ? "stores.asset.notYours" : "stores.err.loadFailed")}</p>
        : all.length === 0 ? (
          <StoresEmpty testId="tag-empty" text={t("stores.assets.noLines")} hint={t("stores.asset.noLinesHint")}
            action={can("materials.grn.capture") ? <Link to="/stores/receive-goods" className="gd-empty-act">{t("nav.storesReceiveGoods")}</Link>
              : <Link to="/stores/assets" className="gd-empty-act">{t("nav.storesAssets")}</Link>} />
        ) : <TagForm lines={all} initial={search.grnLineId} />}
    </div>
  );
});

function TagForm({ lines, initial }: { lines: WireTagLine[]; initial?: string }): React.ReactElement {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const refusal = useRefusal();
  const [lineId, setLineId] = useState(initial !== undefined && lines.some((l) => l.grnLineId === initial) ? initial : lines[0]!.grnLineId);
  const line = lines.find((l) => l.grnLineId === lineId) ?? lines[0]!;
  const owed = Math.max(0, line.qty - line.tagged);
  const [count, setCount] = useState(String(owed));
  const [serials, setSerials] = useState("");
  const [said, setSaid] = useState<Said>(null);
  const [made, setMade] = useState<{ id: string; tagNo: string }[] | null>(null);
  const n = Number(count);
  const okCount = Number.isInteger(n) && n >= 1 && n <= owed;
  const typed = serials.split(/\r?\n/).map((s) => s.trim()).filter((s) => s !== "");
  const tooMany = okCount && typed.length > n;
  const choose = (id: string): void => {
    const l = lines.find((x) => x.grnLineId === id);
    setLineId(id); setCount(String(Math.max(0, (l?.qty ?? 0) - (l?.tagged ?? 0)))); setSerials(""); setSaid(null); setMade(null);
  };
  if (made !== null) {
    return (
      <section className="sap-card pad" data-testid="asset-tag-done">
        <Notice n={said} />
        <div className="sap-card">
          {made.map((u) => (
            <div key={u.id} className="sap-row"><span className="main"><span className="nm">{line.itemName}</span><span className="meta"><TagNo tagNo={u.tagNo} /></span></span>
              <Link to="/stores/asset" search={{ unit: u.id }} className="sa-btn">{t("stores.asset.open")}</Link></div>
          ))}
        </div>
        <button type="button" className="sap-big" onClick={() => choose(line.grnLineId)}>{t("stores.asset.tagMore")}</button>
      </section>
    );
  }
  return (
    <section className="sap-card pad" data-testid="asset-tag-form">
      <label className="sa-field">
        <span>{t("stores.asset.f.item")}</span>
        <select aria-label={t("stores.asset.f.item")} value={line.grnLineId} onChange={(e) => choose(e.target.value)} data-testid="tag-line">
          {lines.map((l) => (
            <option key={l.grnLineId} value={l.grnLineId}>{`${l.itemName} · ${t("stores.asset.delivery", { no: l.grnNo.slice(-4) })} · ${t("stores.asset.toTag", { count: l.qty - l.tagged })}`}</option>
          ))}
        </select>
        <span className="hint">{t("stores.assets.taggedOf", { tagged: line.tagged, qty: line.qty })}</span>
      </label>
      <div className="sa-two">
        <label className="sa-field">
          <span>{t("stores.asset.f.howMany")}</span>
          <input inputMode="numeric" aria-label={t("stores.asset.f.howMany")} value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ""))} data-testid="tag-count" />
          <span className="hint">{t("stores.asset.f.howManyHint", { count: owed })}</span>
        </label>
        <div className="sa-field">
          <span>{t("stores.asset.f.place")}</span>
          <span style={{ fontWeight: 400, minHeight: 40, display: "flex", alignItems: "center" }} data-testid="tag-place">{line.place ?? "—"}</span>
          <span className="hint">{t("stores.asset.f.placeHint")}</span>
        </div>
      </div>
      <label className="sa-field">
        <span>{t("stores.asset.f.serials")} <span className="opt">{t("stores.asset.optional")}</span></span>
        <textarea aria-label={t("stores.asset.f.serials")} rows={Math.min(8, Math.max(3, okCount ? n : 3))} value={serials} onChange={(e) => setSerials(e.target.value)} data-testid="tag-serials"
          style={{ fontFamily: "'IBM Plex Mono', monospace" }} />
        <span className="hint">{t("stores.asset.f.serialsHint")}</span>
      </label>
      {okCount && <p className={tooMany ? "sa-note no" : "sap-explain"} data-testid="tag-summary">
        {tooMany ? t("stores.asset.tooManySerials", { serials: typed.length, count: n }) : t("stores.asset.serialsFor", { serials: typed.length, count: n })}
      </p>}
      <Notice n={said} />
      <SubmitButton plain className="sap-big" disabled={!okCount || tooMany} data-testid="tag-go" onClick={async () => {
        try {
          const r = await tagUnits(line.grnLineId, Array.from({ length: n }, (_, i) => ({ serial: typed[i] ?? null })));
          if (readPrintSetting().mode !== "relay") {
            for (const u of r.units) { const doc = await assetLabel(u.id).catch(() => null); if (doc !== null) void printDocumentHere(doc); }
          }
          setSaid({ text: t("stores.assets.printed"), ok: true });
          setMade(r.units);
          await qc.invalidateQueries({ queryKey: ["stores", "assets"] });
        } catch (e) { setSaid({ text: refusal(e), ok: false }); }
      }}>{okCount ? t("stores.asset.tagPrintN", { count: n }) : t("stores.assets.tagPrint")}</SubmitButton>
    </section>
  );
}

/* ═══════════════════════════════ /stores/condemn — Scrap, the committee's phone ═══════════════════════════════ */

/**
 * S4b (#1114, spec "Condemnation (phone, signer)") — each proposal this person may sign: unit · reason · cost · age ·
 * repairs in 12 months · each seat in words, and one primary, Sign; "Object" asks one line of why. Refusals in words.
 */
export const StoresCondemnSign = withStoresDock(function StoresCondemnSign(): React.ReactElement {
  const { t } = useTranslation();
  const lang = useLang();
  const qc = useQueryClient();
  const search = useSearch({ strict: false }) as { c?: string };
  const q = useQuery({ queryKey: ["stores", "condemn", "to-sign"], queryFn: condemnationsToSign, retry: false });
  const [said, setSaid] = useState<Said>(null);
  const rows = [...(q.data?.rows ?? [])].sort((a, b) => Number(b.id === search.c) - Number(a.id === search.c));
  const refusal = useRefusal();
  const after = (text: string): void => { setSaid({ text, ok: true }); void qc.invalidateQueries({ queryKey: ["stores", "condemn"] }); };
  // A refusal (already signed, a seat taken meanwhile) says so in words and re-reads the list, so the card shows the truth.
  const refused = (e: unknown): void => { setSaid({ text: refusal(e), ok: false }); void qc.invalidateQueries({ queryKey: ["stores", "condemn"] }); };
  return (
    <div data-testid="stores-condemn" className="pp sap stores-ui" data-lang={lang}>
      <Offline />
      <Head screen="scrap" title={t("stores.assets.cond.signTitle")} sub={q.data === undefined ? undefined : t("stores.asset.scrapSub", { count: rows.length })} tour="scrap-title" />
      <Notice n={said} />
      {q.data === undefined && !q.isError ? <Loading />
        : q.isError ? <p className="sa-note no">{refusal(q.error)}</p>
        : rows.length === 0 ? <StoresEmpty testId="scrap-empty" text={t("stores.asset.nothingToSign")} hint={t("stores.assets.nothingToSignHint")} />
        : rows.map((c) => <SignCard key={c.id} c={c} lang={lang} onDone={after} onFail={refused} />)}
    </div>
  );
});

function SignCard({ c, lang, onDone, onFail }: { c: WireCondemnation; lang: string; onDone: (text: string) => void; onFail: (e: unknown) => void }): React.ReactElement {
  const { t } = useTranslation();
  const [objecting, setObjecting] = useState(false);
  const [why, setWhy] = useState("");
  return (
    <section data-testid={`sign-${c.id}`} className="sap-card pad">
      <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
        <div className="sap-head" style={{ flex: 1, minWidth: 0 }}>
          <strong style={{ fontSize: 17, overflowWrap: "anywhere" }}>{c.unit.name}</strong>
          <span className="sap-sub"><TagNo tagNo={c.unit.tagNo} />{` · ${c.condNo}`}</span>
        </div>
        <CondPill status={c.status} />
      </div>
      <dl className="sap-facts">
        <dt>{t("stores.assets.cond.col.reason")}</dt><dd>{t(`stores.assets.cond.r.${c.reason}`)}</dd>
        {c.note !== null && c.note !== "" && <><dt>{t("stores.assets.cond.note")}</dt><dd>{c.note}</dd></>}
        {"costPaise" in c && <><dt>{t("stores.assets.cost")}</dt><dd>{c.costPaise == null ? t("stores.assets.costUnknown") : money(c.costPaise)}</dd></>}
        <dt>{t("stores.assets.cond.age")}</dt><dd>{c.ageYears === null ? "—" : t("stores.assets.cond.years", { count: c.ageYears })}</dd>
        <dt>{t("stores.assets.cond.repairs")}</dt><dd>{String(c.repairs12m)}</dd>
        <dt>{t("stores.asset.where")}</dt><dd>{c.unit.department ?? c.unit.place}</dd>
        <dt>{t("stores.asset.askedBy")}</dt><dd>{`${c.proposedBy.name} · ${assetDay(istDay(c.proposedAt), lang)}`}</dd>
      </dl>
      <div>
        <span className="tag">{t("stores.asset.signatures")}</span>
        {c.seats.map((s) => (
          <div key={s.seat} className="sap-seat">
            <span>{t(`stores.assets.cond.seat.${s.seat}`)}</span>
            {s.signed === null
              ? <span className="sa-pill gd">{t("stores.assets.cond.status.pending")}</span>
              : <span className="who">{`${s.signed.by} · ${assetDay(istDay(s.signed.at), lang)}`}</span>}
          </div>
        ))}
      </div>
      {objecting ? (
        <div className="sa-sheet">
          <label className="sa-field">
            <span>{t("stores.assets.why")}</span>
            <input aria-label={t("stores.assets.why")} maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} autoFocus />
          </label>
          <div className="sa-acts">
            <SubmitButton plain className="sa-btn pri" disabled={why.trim() === ""} onClick={async () => {
              try { await objectCondemnation(c.id, why.trim()); onDone(t("stores.assets.cond.objectedDone")); } catch (e) { onFail(e); }
            }}>{t("stores.assets.cond.object")}</SubmitButton>
            <button type="button" className="sa-btn" onClick={() => setObjecting(false)}>{t("stores.assets.cancel")}</button>
          </div>
        </div>
      ) : (
        <div className="sa-acts">
          <SubmitButton plain className="sa-btn pri" disabled={!c.can.sign} style={{ flex: "1 1 160px", minHeight: 48 }} onClick={async () => {
            try { await signCondemnation(c.id); onDone(t("stores.assets.cond.signed")); } catch (e) { onFail(e); }
          }}>{t("stores.assets.cond.sign")}</SubmitButton>
          <button type="button" className="sa-btn red" disabled={!c.can.object} onClick={() => setObjecting(true)}>{t("stores.assets.cond.object")}</button>
        </div>
      )}
    </section>
  );
}
