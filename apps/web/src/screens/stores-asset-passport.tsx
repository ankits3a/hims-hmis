import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import { acceptAssetTransfer, assetFoundHere, assetLabel, getCondemnation, returnToUse } from "../lib/assets-api";
import { printDocumentHere, readPrintSetting } from "../lib/browser-print";
import { myShelves } from "../lib/stores-api";
import {
  CondPill, CondemnSheet, DetailsSheet, DisposeForm, DuePill, FaultSheet, LossForm, Notice, PaperSheet, RepairSheet, StatusPill, TagNo, TransferSheet,
  WithdrawSheet, assetDay, dueTone, dueWords, istDay, lifeWords, money, signedOf, useRefusal,
} from "./stores-assets-kit";
import type { Said } from "./stores-assets-kit";
import type { StoresCondemnationStatus, WireAssetDue, WireAssetLookup, WireAssetPassportForeign, WireAssetPassportFull } from "@hmis/contracts";

/**
 * #1154 (phase 2, slice R9) — THE ASSET PASSPORT, the board's Assets.dc.html drawer. The same markup is the side drawer on
 * `/stores/assets` and the page a scan opens on the phone (`/stores/asset`): the QR, the name, tag · serial · bought,
 * the state (and what falls due next); where it is, who has it, when it was last seen, warranty, service contract;
 * "Its life" (every fact, newest first: received, tagged, moved and who received it, services, rounds); and its acts —
 * the board's three first (Move to another place, Log a repair, Ask to scrap), then the rest of S4's (report a fault,
 * accept, add details, print the label, withdraw / back in use, the regulator's paper). Each act shows only for whoever
 * the server says may do it (`can`); every act is the S4 intent it was.
 */
type Sheet = null | "fault" | "details" | "transfer" | "repair" | "withdraw" | "condemn" | "paper";

export function Passport({ p, onChange, variant, onClose, onAnother }: {
  p: WireAssetPassportFull; onChange: (p: WireAssetLookup) => void; variant: "drawer" | "page"; onClose?: () => void; onAnother?: () => void;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("hi") ? "hi" : "en";
  const qc = useQueryClient();
  const refusal = useRefusal();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [said, setSaid] = useState<Said>(null);
  const done = (next: WireAssetLookup, text: string): void => {
    onChange(next);
    setSheet(null);
    setSaid({ text, ok: true });
    void qc.invalidateQueries({ queryKey: ["stores", "assets"] });
  };
  const fail = (e: unknown): void => setSaid({ text: refusal(e), ok: false });
  const open = (s: Sheet): void => { setSaid(null); setSheet(s); };
  const printLabel = (): void => {
    if (readPrintSetting().mode === "relay") return;
    assetLabel(p.unit.id).then((doc) => { if (doc !== null) void printDocumentHere(doc); }).catch(fail);
  };
  const life = p.life ?? p.events;
  const seen = life.find((e) => e.kind === "verified_seen");
  const bought = p.boughtOn ?? null;
  const cond = p.condemnation != null && (p.condemnation.status === "pending" || p.condemnation.status === "approved" || p.condemnation.status === "objected") ? p.condemnation : null;

  // The acts: accept first when it waits on this person; then the board's three; on the phone Report fault leads.
  type Act = { key: string; label: string; run: () => void };
  const board: Act[] = [
    ...(p.can.transfer ? [{ key: "transfer", label: t("stores.asset.move"), run: () => open("transfer") }] : []),
    ...(p.can.addDetails ? [{ key: "repair", label: t("stores.asset.logRepair"), run: () => open("repair") }] : []),
    ...(p.can.condemn === true ? [{ key: "condemn", label: t("stores.asset.askScrap"), run: () => open("condemn") }] : []),
  ];
  const fault: Act[] = p.can.reportFault ? [{ key: "fault", label: t("stores.assets.reportFault"), run: () => open("fault") }] : [];
  const accept: Act[] = p.can.acceptTransfer ? [{
    key: "accept", label: t("stores.assets.accept"),
    run: () => { acceptAssetTransfer(p.unit.tagNo).then((n) => done(n, t("stores.assets.accepted"))).catch(fail); },
  }] : [];
  const acts = [...accept, ...(variant === "page" ? [...fault, ...board] : [...board, ...fault])];
  const more: Act[] = [
    ...(p.can.addDetails ? [{ key: "details", label: t("stores.assets.addDetails"), run: () => open("details") }, { key: "label", label: t("stores.assets.printLabel"), run: printLabel }] : []),
    ...(p.can.withdraw === true ? [{ key: "withdraw", label: t("stores.assets.withdraw"), run: () => open("withdraw") }] : []),
    ...(p.can.returnToUse === true ? [{ key: "back", label: t("stores.assets.returnToUse"), run: () => { returnToUse(p.unit.id).then((n) => done(n, t("stores.assets.backInUse"))).catch(fail); } }] : []),
    ...(p.can.addDetails && p.regulatedBy != null && p.regulatorPaper !== true ? [{ key: "paper", label: t("stores.assets.cond.addPaper"), run: () => open("paper") }] : []),
  ];

  const due = (d: WireAssetDue | null, what: "warranty" | "amc" | "calibration"): React.ReactNode => d === null ? <span className="dim">{t("stores.assets.noDate")}</span> : (
    <><span>{t(what === "calibration" ? "stores.asset.dueOn" : "stores.asset.till", { day: assetDay(d.date, lang) })}</span>{d.word !== "ok" && <DuePill w={d.word} />}</>
  );
  // What falls due next is the fact it belongs to (#1114 D19 reads it there: its date and its word).
  const nextOf = (what: "warranty" | "amc" | "calibration"): string | undefined => (p.next?.what === what ? "asset-next" : undefined);

  return (
    <section className="sa-pass" data-testid="asset-passport" aria-label={p.unit.name}>
      <div className="sa-ph">
        <div className="qr" role="img" aria-label={t("stores.asset.qr", { tag: p.unit.tagNo })}><QRCodeSVG value={p.unit.tagNo} size={52} /></div>
        <div className="sa-pt">
          <h2 data-testid="asset-name" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.unit.name}</h2>
          <span className="sub">
            <TagNo tagNo={p.unit.tagNo} />
            {p.unit.serial !== null && ` · ${t("stores.asset.serialNo", { serial: p.unit.serial })}`}
            {bought !== null && ` · ${t("stores.asset.bought", { day: assetDay(bought, lang) })}`}
          </span>
          <div className="pills">
            {p.transfer !== null ? <span className="sa-pill">{t("stores.assets.onItsWay", { dept: p.transfer.toDepartmentName })}</span> : <StatusPill status={p.status} />}
            {p.next !== null && p.next.word !== "ok" && <span className={`sa-pill ${dueTone(p.next.word)}`} data-testid="asset-due-pill">{dueWords(t, p.next)}</span>}
            {p.replace && <span className="sa-pill gd">{t("stores.assets.what.replace")}</span>}
          </div>
        </div>
        {variant === "drawer" && onClose !== undefined && <button type="button" className="x" aria-label={t("stores.asset.close")} onClick={onClose}>×</button>}
      </div>

      <div className="sa-pb">
        {p.tagReplaced && <p className="sa-note no">{t("stores.assets.tagReplaced")}</p>}
        <dl className="sa-facts">
          <dt>{t("stores.asset.where")}</dt><dd>{p.place.name}</dd>
          <dt>{t("stores.asset.whoHas")}</dt>
          <dd>{p.out !== null ? `${t("stores.gate.dueBack", { date: assetDay(p.out.dueBack, lang) })} · ${p.out.passNo.slice(-4)}` : p.department?.name ?? t("stores.asset.theStore")}</dd>
          <dt>{t("stores.asset.lastSeen")}</dt>
          <dd>{seen === undefined ? <span className="dim">{t("stores.asset.notInRound")}</span> : t("stores.asset.seenInRound", { day: assetDay(istDay(seen.at), lang) })}</dd>
          <dt>{t("stores.assets.what.warranty")}</dt><dd data-testid={nextOf("warranty")}>{due(p.dues.warranty, "warranty")}</dd>
          <dt>{t("stores.asset.contract")}</dt><dd data-testid={nextOf("amc")}>{due(p.dues.amc, "amc")}</dd>
          {(p.dues.calibration !== null || p.next?.what === "calibration") && (
            <><dt>{t("stores.assets.what.calibration")}</dt><dd data-testid={nextOf("calibration")}>{due(p.dues.calibration ?? (p.next === null ? null : { date: p.next.date, word: p.next.word }), "calibration")}</dd></>
          )}
          <dt>{t("stores.assets.putToUse")}</dt><dd>{p.putToUse === null ? <span className="dim">{t("stores.assets.noDate")}</span> : assetDay(p.putToUse, lang)}</dd>
          {"costPaise" in p && <><dt>{t("stores.assets.cost")}</dt><dd>{p.costPaise == null ? t("stores.assets.costUnknown") : money(p.costPaise)}</dd></>}
          {p.device !== null && <><dt>{t("stores.assets.device")}</dt><dd>{`${p.device.name} · ${p.device.status}`}</dd></>}
          {p.regulatedBy != null && (
            <><dt>{t("stores.assets.cond.regulated")}</dt>
              <dd><span className={`sa-pill ${p.regulatorPaper === true ? "gr" : "gd"}`}>{t(p.regulatorPaper === true ? "stores.assets.cond.paperOnFile" : "stores.assets.cond.paperNeeded")}</span></dd></>
          )}
        </dl>

        {cond !== null && <ScrapPanel id={cond.id} condNo={cond.condNo} kind={cond.kind} status={cond.status} onDone={(text) => { setSaid({ text, ok: true }); void qc.invalidateQueries({ queryKey: ["stores"] }); }} onFail={fail} />}

        <Notice n={said} />
        {sheet === "fault" && <FaultSheet unitId={p.unit.id} onDone={(n) => done(n, t("stores.assets.faultDone"))} onFail={fail} onCancel={() => setSheet(null)} />}
        {sheet === "details" && <DetailsSheet unitId={p.unit.id} onDone={(n) => done(n, t("stores.assets.saved"))} onFail={fail} onCancel={() => setSheet(null)} />}
        {sheet === "repair" && <RepairSheet unitId={p.unit.id} open={p.status === "under_repair"} onDone={(n) => done(n, t("stores.assets.saved"))} onFail={fail} onCancel={() => setSheet(null)} />}
        {sheet === "withdraw" && <WithdrawSheet unitId={p.unit.id} onDone={(n) => done(n, t("stores.assets.withdrawn"))} onFail={fail} onCancel={() => setSheet(null)} />}
        {sheet === "paper" && <PaperSheet unitId={p.unit.id} onDone={(n) => done(n, t("stores.assets.saved"))} onFail={fail} onCancel={() => setSheet(null)} />}
        {sheet === "transfer" && <TransferSheet unitId={p.unit.id} from={p.place.id} onDone={(n) => done(n, t("stores.assets.transferAsked"))} onFail={fail} onCancel={() => setSheet(null)} />}
        {sheet === "condemn" && (
          <CondemnSheet unitId={p.unit.id} onFail={fail} onCancel={() => setSheet(null)}
            onDone={() => { setSheet(null); setSaid({ text: t("stores.asset.scrapAsked"), ok: true }); void qc.invalidateQueries({ queryKey: ["stores", "assets"] }); }} />
        )}

        <div className="sa-life" data-testid="asset-life">
          <span className="tag">{t("stores.asset.life")}</span>
          <ol>
            {life.map((e, i) => (
              <li key={`${e.at}-${String(i)}`}><span className="when">{assetDay(istDay(e.at), lang)}</span><span className="what">{lifeWords(t, lang, e)}</span></li>
            ))}
          </ol>
        </div>
      </div>

      {(acts.length > 0 || more.length > 0 || onAnother !== undefined) && (
        <div className="sa-pf" data-testid="asset-acts">
          {acts.length > 0 && (
            <div className="sa-acts">
              {acts.map((a, i) => <button key={a.key} type="button" className={i === 0 ? "sa-btn pri" : "sa-btn"} data-testid={`asset-act-${a.key}`} onClick={a.run}>{a.label}</button>)}
            </div>
          )}
          {(more.length > 0 || onAnother !== undefined) && (
            <div className="sa-more">
              {more.map((a) => <button key={a.key} type="button" className="sa-quiet" data-testid={`asset-act-${a.key}`} onClick={a.run}>{a.label}</button>)}
              {onAnother !== undefined && <button type="button" className="sa-quiet" onClick={onAnother}>{t("stores.assets.another")}</button>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * S4b on the passport: the open scrap (or loss) proposal — its number, its word, who has signed — and, once the
 * committee and the approvals agree, its last act for whoever may take it: sell or hand over (`can.dispose`), write off
 * a loss (`can.writeOff`); a seat holder signs on the Scrap screen. A reader the proposal is hidden from sees the word only.
 */
function ScrapPanel({ id, condNo, kind, status, onDone, onFail }: {
  id: string; condNo: string; kind: "condemn" | "loss"; status: StoresCondemnationStatus; onDone: (text: string) => void; onFail: (e: unknown) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["stores", "assets", "condemnation", id], queryFn: () => getCondemnation(id), retry: false });
  const c = q.data;
  const s = c === undefined ? null : signedOf(c);
  return (
    <div className="sa-scrap" data-testid="asset-condemnation">
      <div className="sa-acts" style={{ gap: 8 }}>
        <strong>{t(kind === "loss" ? "stores.assets.cond.loss" : "stores.assets.cond.title")}</strong>
        <span className="tg">{condNo}</span>
        <CondPill status={c?.status ?? status} />
        {s !== null && <span className="dim">{t("stores.asset.signedOf", { n: s.n, of: s.of })}</span>}
      </div>
      {c !== undefined && c.seats.map((x) => (
        <div key={x.seat} className="seat">
          <span>{t(`stores.assets.cond.seat.${x.seat}`)}</span>
          <span>{x.signed === null ? t("stores.assets.cond.status.pending") : `${x.signed.by} · ${t(x.signed.kind === "sign" ? "stores.assets.cond.signed" : "stores.assets.cond.objectedDone")}`}</span>
        </div>
      ))}
      {c?.can.sign === true && <Link to="/stores/condemn" search={{ c: c.id }} className="sa-btn pri">{t("stores.asset.signOrObject")}</Link>}
      {c?.can.dispose === true && <DisposeForm c={c} onDone={() => onDone(t("stores.assets.cond.disposedDone"))} onFail={onFail} />}
      {c?.can.writeOff === true && <LossForm c={c} onDone={() => onDone(t("stores.assets.cond.writtenOffDone"))} onFail={onFail} />}
    </div>
  );
}

/** Another department's unit: its name, tag, whose it is, and Found here. Nothing else (no cost, no history). */
export function ForeignPassport({ p, onDone }: { p: WireAssetPassportForeign; onDone: () => void }): React.ReactElement {
  const { t } = useTranslation();
  const refusal = useRefusal();
  const shelves = useQuery({ queryKey: ["stores", "my-shelves"], queryFn: myShelves, retry: false });
  const [shelfId, setShelfId] = useState("");
  const [said, setSaid] = useState<Said>(null);
  const list = shelves.data?.shelves ?? [];
  const here = shelfId !== "" ? shelfId : list.length === 1 ? list[0]!.id : "";
  const dept = p.belongsTo.departmentName;
  return (
    <section className="sap-card pad" data-testid="asset-foreign">
      {p.tagReplaced && <p className="sa-note no">{t("stores.assets.tagReplaced")}</p>}
      <div className="sap-head">
        <strong data-testid="asset-name" style={{ fontSize: 17, overflowWrap: "anywhere" }}>{p.unit.name}</strong>
        <span className="sap-sub"><TagNo tagNo={p.unit.tagNo} /></span>
      </div>
      <p style={{ margin: 0, fontWeight: 700, fontSize: 18 }}>{t("stores.assets.belongsTo", { dept })}</p>
      <Notice n={said} />
      {said?.ok !== true && (
        <>
          {list.length > 1 && (
            <label className="sa-field">
              <span>{t("stores.assets.whereAreYou")}</span>
              <select aria-label={t("stores.assets.whereAreYou")} value={shelfId} onChange={(e) => setShelfId(e.target.value)}>
                <option value="" />
                {list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          )}
          <button type="button" className="sap-big" disabled={here === ""}
            onClick={() => assetFoundHere(p.unit.id, here).then(() => setSaid({ text: t("stores.assets.told", { dept }), ok: true })).catch((e: unknown) => setSaid({ text: refusal(e), ok: false }))}>
            {t("stores.assets.foundHere")}
          </button>
        </>
      )}
      <button type="button" className="sa-quiet" onClick={onDone}>{t("stores.assets.another")}</button>
    </section>
  );
}
