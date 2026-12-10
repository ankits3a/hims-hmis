import { useEffect, useRef, useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { approveTicket, declineTicket, storesErrorCode, ticketsToApprove } from "../lib/stores-api";
import type { WireTicket } from "@hmis/contracts";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresEmpty, StoresFind } from "../components/stores/stores-guide";
import {
  ReqNo, WARD_ROOT, WARD_STYLE, WardChips, WardHead, WardLoading, WardOffline, WardSearch, matchesWords, refusalWords, sinceWords, unitWord, wardLang,
} from "./stores-ward-kit";

/**
 * #1154 phase 2, slice R6 — TO APPROVE (`/stores/approve`), the HOD's phone: the requests waiting for them, one card each —
 * the ward, what it asks for, how urgent, who asked and how long ago — with Approve in one tap (D10 job 2: 2 taps from
 * home), "Change amounts" (the approve quantity per line, never above what was asked) and Decline with a reason (the
 * label above the box, "Reason needed" right under it, Cancel to go back). The deep-linked request comes first, then
 * emergencies, then the server's order (the clock). Who may approve is the server's, exactly as built (S2a #1112: the
 * grant at the request's department; one's own request is refused as "Your own ticket").
 *
 * No money: the request read carries none (department screens show no money, #1111); "Over budget" shows as a word when
 * the month's budget stamp says so (S5a #1115).
 */
type Chip = "all" | "urgent";
const rank = (tk: WireTicket, focus: string | undefined): number => (tk.id === focus ? 0 : tk.priority === "emergency" ? 1 : 2);

export const StoresApprove = withStoresDock(function StoresApprove(): React.ReactElement {
  const { t, i18n } = useTranslation();
  const { ticket: focus } = useSearch({ strict: false }) as { ticket?: string };
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<Chip>("all");
  const q = useQuery({ queryKey: ["stores", "to-approve"], queryFn: ticketsToApprove, retry: false });
  const tickets = [...(q.data?.tickets ?? [])].sort((a, b) => rank(a, focus) - rank(b, focus));
  const found = tickets.filter((tk) => matchesWords(query, tk.indentNo.slice(-4), tk.department.name, tk.requestedBy.name, tk.lines.map((l) => l.itemName).join(" ")));
  const urgent = (tk: WireTicket): boolean => tk.priority !== "routine";
  const shown = found.filter((tk) => chip === "all" || urgent(tk));
  return (
    <div data-testid="stores-approve" className={WARD_ROOT} data-lang={wardLang(i18n.language)} style={WARD_STYLE}>
      <WardOffline />
      <WardHead screen="approve" title={t("nav.storesToApprove")}
        sub={q.data === undefined ? null : t("stores.ward.appr.waiting", { count: tickets.length })} tour="approve-title" />
      {q.isError ? (
        <>
          <StoresFind />
          <p role="alert" className="swd-said no" style={{ margin: 0 }}>{t(storesErrorCode(q.error) === "not_permitted" ? "stores.ticket.notYourDept" : "stores.err.loadFailed")}</p>
        </>
      ) : q.data === undefined ? <WardLoading /> : tickets.length === 0 ? (
        <>
          <StoresFind />
          <StoresEmpty text={t("stores.ticket.nothingToApprove")} hint={t("stores.ticket.emptyApproveHint")}
            action={<Link to="/stores" className="gd-empty-act">{t("stores.ticket.emptyHome")}</Link>} />
        </>
      ) : (
        <>
          <WardSearch value={query} onChange={setQuery} label={t("stores.ward.appr.search")} placeholder={t("stores.ward.appr.search")} testId="approve-search" />
          <WardChips chosen={chip} onChoose={setChip} label={t("stores.ward.chip.label")}
            chips={[{ key: "all", label: t("stores.ward.chip.all"), n: found.length }, { key: "urgent", label: t("stores.ward.appr.urgent"), n: found.filter(urgent).length, tone: "gd" }]} />
          <div data-tour="approve-list" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {shown.length === 0 && <p className="dim" style={{ margin: 0 }}>{t("stores.ward.noMatch")}</p>}
            {shown.map((tk, i) => <ApproveCard key={tk.id} ticket={tk} focused={tk.id === focus} first={i === 0} />)}
          </div>
        </>
      )}
    </div>
  );
});

function ApproveCard({ ticket, focused, first }: { ticket: WireTicket; focused: boolean; first: boolean }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [qty, setQty] = useState<Record<number, number>>({});
  const [editing, setEditing] = useState(focused);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => { if (focused) ref.current?.scrollIntoView?.({ block: "center" }); }, [focused]);
  const done = (): Promise<void> => qc.invalidateQueries({ queryKey: ["stores", "to-approve"] });
  const items = ticket.lines.map((l) => `${l.itemName} × ${String(qty[l.lineIdx] ?? l.qtyBase)}`).join(", ");
  const over = (ticket.approval as { overBudget?: boolean }).overBudget === true;
  const tone = ticket.priority === "emergency" ? "rd" : ticket.priority === "urgent" ? "gd" : "";
  const act = (p: Promise<unknown>): void => {
    setBusy(true); setSaid(null);
    p.then(done).catch((e: unknown) => setSaid(refusalWords(t, e))).finally(() => setBusy(false));
  };
  return (
    <section ref={ref} className={`swd-card${ticket.priority === "routine" ? "" : ` ${ticket.priority}`}`} data-testid={`approve-${ticket.id}`}
      data-focused={focused ? "true" : undefined} data-open={editing || declining ? "true" : undefined} data-tour={first ? "approve-card" : undefined}>
      <div className="ch">
        <div className="main">
          <span className="top">
            <ReqNo id={ticket.id} no={ticket.indentNo} />
            {ticket.priority !== "routine" && <span className={`swd-pill ${tone}`}>{t(`stores.ticket.priority.${ticket.priority}`)}</span>}
            {over && <span className="swd-pill gd">{t("stores.planner.over")}</span>}
            <span className="dim" style={{ fontSize: 13 }}>{sinceWords(t, ticket.clockFrom)}</span>
          </span>
          <span className="who">{ticket.department.name}</span>
          <span className="items">{items}</span>
          <span className="s">{`${t("stores.ux.by", { name: ticket.requestedBy.name })} · ${t("stores.ward.appr.lines", { count: ticket.lines.length })}`}</span>
          {ticket.emergencyReason !== null && <span className="s" style={{ color: "var(--red)" }}>{ticket.emergencyReason}</span>}
        </div>
      </div>
      {(editing || declining || said !== null) && (
        <div className="cb">
          {editing && (
            <div className="swd-lines appr" data-testid={`approve-lines-${ticket.id}`}>
              <div className="lh"><span>{t("stores.ticket.item")}</span><span className="r">{t("stores.ticket.asked")}</span><span className="r">{t("stores.ticket.approveQty")}</span></div>
              {ticket.lines.map((l) => (
                <div key={l.lineIdx} className="ln">
                  <span className="nm">{l.itemName}<span className="u">{unitWord(2, l.baseUom, i18n.language)}</span></span>
                  <span className="n">{String(l.qtyBase)}</span>
                  <input type="number" inputMode="numeric" min={0} max={l.qtyBase} className="in swd-num" aria-label={`${t("stores.ticket.approveQty")} · ${l.itemName}`}
                    value={qty[l.lineIdx] ?? l.qtyBase}
                    onChange={(e) => setQty((c) => ({ ...c, [l.lineIdx]: Math.min(l.qtyBase, Math.max(0, Number(e.target.value.replace(/\D/g, "") || "0"))) }))} />
                </div>
              ))}
              <span className="dim" style={{ fontSize: 12, paddingTop: 4 }}>{t("stores.ward.appr.onlyDown")}</span>
            </div>
          )}
          {declining && (
            <label className="swd-field">
              <span>{t("stores.ticket.reason")}</span>
              <textarea className="in" aria-label={t("stores.ticket.reason")} value={reason}
                onChange={(e) => { setReason(e.target.value); if (e.target.value.trim() !== "") setReasonMissing(false); }} />
              {reasonMissing && <span role="alert" className="bad">{t("stores.ticket.reasonNeeded")}</span>}
            </label>
          )}
          {said !== null && <p role="status" className="swd-said no" style={{ margin: 0 }}>{said}</p>}
        </div>
      )}
      <div className="cf stack">
        {!declining && (
          <button type="button" className="swd-pri" disabled={busy} onClick={() => {
            act(approveTicket(ticket.id, ticket.lines.map((l) => ({ lineIdx: l.lineIdx, qtyBase: qty[l.lineIdx] ?? l.qtyBase }))));
          }}>{t("stores.ticket.approve")}</button>
        )}
        {!declining && !editing && <button type="button" className="swd-sec" onClick={() => setEditing(true)}>{t("stores.ward.appr.change")}</button>}
        <button type="button" className={declining ? "swd-pri" : "swd-sec"} style={declining ? { background: "var(--red)" } : undefined} disabled={busy} onClick={() => {
          if (!declining) { setDeclining(true); setEditing(false); return; }
          if (reason.trim() === "") { setReasonMissing(true); return; }
          act(declineTicket(ticket.id, reason));
        }}>{t("stores.ticket.decline")}</button>
        {declining && (
          <button type="button" className="swd-sec" onClick={() => { setDeclining(false); setReason(""); setReasonMissing(false); }}>{t("stores.ticket.cancel")}</button>
        )}
      </div>
    </section>
  );
}
