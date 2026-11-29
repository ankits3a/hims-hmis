import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "../../lib/auth";
import { ApiError, newIdempotencyKey } from "../../lib/api";
import { fetchCurrentSession } from "../../lib/billing-api";
import { usePaletteOptional } from "../../components/command-palette";
import { useCopilot } from "../../lib/use-copilot";
import {
  billDispense, claimDispense, confirmDispenseUpi, fetchClosing, confirmDispenseSlip, declineLine, fetchCounterSummary, fetchDispense, fetchMyFullName, fetchMyRegistration, fetchMyShift, fetchPharmacySettings, fetchQueue, findAtCounter, handOverDispense, openBalanceDispense,
  pharmacyErrorCode, pharmacyErrorText, pickDispense, previewBill, verifyDispense,
} from "../../lib/pharmacy-api";
import { istClock, istDateLabel } from "../desk-one/model";
import { heldByAnother, holdOf, initialsOf, ticketLabel, whoLabel } from "./model";
import { BillRail, heldUntil, holdEnded, rupees } from "./bill";
import type { AppliedDiscount as SheetDiscount } from "./discount";
import { noteDraftSaved, say, useDeskLog, useDraftNotice } from "./log";
import { CycleCountOverlay, CyclePill, useCycleToday } from "./cycle-count";
import { Dossier, QueueList, QueueOverlay } from "./rails";
import { DonePaper } from "./paper";
import { SlipSheet } from "./slip";
import { PaperRxSheet } from "./paper-rx";
import { IpChargeSheet } from "./ip-charge";
import { RegisterSheet } from "./register-sheet";
import { DraftCard, DuplicateItemsCard, PaymentRunCard, PurchasePlanCard, ReturnPlanCard, ShortBookSheet, duplicateItemsOf, paymentRunPlanOf, purchasePlanOf, returnPlanOf, shortBookDraftOf } from "./short-book";
import type { DuplicateItemsCardData, PaymentRunCardData, PurchasePlanCardData, ReturnPlanCardData, ShortBookDraft, ShortDrug } from "./short-book";
import { TicketPanel } from "./ticket";
import { istToday } from "./work";
import type { DeskLog } from "./log";
import type { CollectResult } from "./lines";
import type {
  ControlledHandover, DeclineReasonCode, HandoverIdentity, PickLine, Tender, UpiQrBill, VerifyLine, WireDispense, WireFindResult, WirePatientSummary,
  WireUpiQr,
} from "../../lib/pharmacy-api";
import "../../styles/paper-pine.css";
import "../desk-one/desk-one.css";
import "./pharmacy-desk.css";

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * PHASE PD — THE PHARMACY DESK: ONE TICKET IN HAND, ONE SCREEN (PD-3, the shell)
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * The owner's instruction of 2026-09-18: three columns, one ticket in hand, the line on the right
 * until you claim. SUPERSEDED 2026-11-13 (spec #1055): TWO columns, as Desk One — the person in hand on the left
 * (296 px), the work on the right; with nobody in hand the line sits in the work column under the search, and a third
 * column, the bill (296 px), opens only when every line is settled and stays until hand-over. The design is the canvas's `Desk.dc.html`; the rules are
 * `docs/superpowers/plans/2026-09-18-phase-pharmacy-desk.md`. This file is the FRAME — header,
 * columns, keys, dock — and the ticket in hand. The line list (PD-4), the substitute sheet (PD-5),
 * the bill (PD-6), the agent (PD-7) and the slip (PD-8) arrive into it.
 *
 * ═══ THE TICKET IN HAND IS THE URL ═══
 *
 * `/pharmacy/desk/<dispense id>` (PD-D7). The owner's queue opens a ticket in a NEW TAB, which
 * needs the ticket to be addressable, and a reload must not drop the patient at the window. The id
 * and not the `P` number: a waiting ticket has no number until verify (PD-D8, owner-gated).
 *
 * ═══ SCANNING IS TAKING ═══
 *
 * A slip scanned at this window is the pharmacist's intent, so a queued ticket found by the field is
 * CLAIMED at once rather than shown with a second button to press. If somebody else holds it the
 * refusal names them (PD-1) and nothing is taken.
 *
 * ═══ EVERY KEYCAP DRAWN IS BOUND (PD-D6) ═══
 *
 * `Q` the whole line · `F8` the hospital's command palette · `N` note a shortage in the short book
 * (parity P1) · `Esc` close, then clear the desk.
 * `S`, `1-4`, `Ctrl+⏎` and `F2` belong to the tasks that build what they press, and are not drawn
 * until then — a keycap that lies is worse than none (`desk-one.tsx`). `F2` is PD-7 C8's: it asks
 * the counter agent, in the dock.
 */
function typingIn(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return el !== null && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

/** The desk's discount: the sheet's, bound to the dispense it was given on. */
type AppliedDiscount = SheetDiscount & { dispenseId: string };

/** What the bill carries: the discount asked and, above 10%, the approval for it. */
function discountBody(d: AppliedDiscount | null): { discount?: { kind: AppliedDiscount["kind"]; value: number; reason: string; approvalId?: string } } {
  if (d === null) return {};
  return { discount: { kind: d.kind, value: d.value, reason: d.reason, ...(d.approvalId === null ? {} : { approvalId: d.approvalId }) } };
}

export function PharmacyDesk({ ticketId }: { ticketId: string | null }): React.ReactElement {
  const { t, i18n } = useTranslation();
  const { actor, username, can } = useAuth();
  const me = actor?.type === "user" ? actor.id : null;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const palette = usePaletteOptional();

  const [inHandId, setInHandId] = useState<string | null>(ticketId);
  useEffect(() => { setInHandId(ticketId); }, [ticketId]);
  const [candidates, setCandidates] = useState<WirePatientSummary[] | null>(null);
  const [overlay, setOverlay] = useState<"queue" | "slip" | "short" | "paper" | "register" | "ipcharge" | "cycle" | null>(null);
  /* 2026-09-30 (owner) — nobody found for a typed name or number: register them here, then the paper sheet. */
  const [registerFrom, setRegisterFrom] = useState<string | null>(null);
  /* 2026-09-30 — the patient found with no e-prescription today: the desk offers the paper-prescription door. */
  const [paperFor, setPaperFor] = useState<{ id: string; uhid: string; label: string; lastDispenseId?: string; balanceDispenseId?: string } | null>(null);
  /* PARITY P1 — the hand-over that just happened HERE prints by itself; reopening an old ticket does not. */
  const [justHandedOver, setJustHandedOver] = useState<string | null>(null);
  /* Spec #1046 D3 — the payment that just happened HERE prints its bill at once; its hand-over then sends the labels alone. */
  const [justBilled, setJustBilled] = useState<string | null>(null);
  /* PARITY P1 — the line the pharmacist is on, so `N` opens the short book prefilled with its drug. */
  const [focusedDrug, setFocusedDrug] = useState<ShortDrug | null>(null);
  /* WALK FINDING 2026-09-29 — the quantities as typed on the ticket in hand, so the bill follows an edit before the tick. */
  const [liveQty, setLiveQty] = useState<{ dispenseId: string; qty: Readonly<Record<number, number | null>> } | null>(null);
  const onLiveQty = useCallback((dispenseId: string, qty: Readonly<Record<number, number | null>>): void => { setLiveQty({ dispenseId, qty }); }, []);
  useEffect(() => { setFocusedDrug(null); }, [inHandId]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [billError, setBillError] = useState<string | null>(null);
  /* Save draft's confirmation, said where the pharmacist is looking — the desk — until the next ticket is in hand. */
  const savedDraft = useDraftNotice();
  const [handOverError, setHandOverError] = useState<string | null>(null);
  /*
    E26 — ONE idempotency key per money act per ticket, kept across a NETWORK failure (no answer:
    the charge may or may not have landed, and the retry must be the same request) and dropped when
    the server ANSWERED (a refusal is final for that body; a corrected tender is a new request).
  */
  const moneyKeys = useRef(new Map<string, string>());
  const keyFor = (act: string, id: string): string => {
    const k = `${act}:${id}`;
    const existing = moneyKeys.current.get(k);
    if (existing !== undefined) return existing;
    const fresh = newIdempotencyKey();
    moneyKeys.current.set(k, fresh);
    return fresh;
  };
  const answered = (act: string, id: string, e: unknown): void => { if (e instanceof ApiError) moneyKeys.current.delete(`${act}:${id}`); };
  const log = useDeskLog();
  /*
    ═══ PD-7 C8 — THE ASK BOX, ON THE SHARED COPILOT ═══
    The hospital's questions ("kitni amoxicillin bachi hai", "kiska paisa pending hai") go to the one
    copilot every seat shares, and are answered by the pharmacy's tools by lookup. A question about
    THIS screen ("ye batch kab expire hoga") is answered from the ticket in hand and nothing is sent.
    Names on the screen are handed over to be masked by value — a name has no shape a pattern finds.
  */
  const [said, setSaid] = useState<string | null>(null);
  const [clock, setClock] = useState(() => istClock());
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => { setClock(istClock()); setNow(new Date()); }, 15_000);
    return () => clearInterval(id);
  }, []);

  const queue = useQuery({ queryKey: ["pharmacy", "queue"], queryFn: fetchQueue, refetchInterval: 10_000 });
  const cycleDay = useCycleToday();
  const summary = useQuery({ queryKey: ["pharmacy", "summary"], queryFn: () => fetchCounterSummary(), refetchInterval: 60_000 });
  /* PARITY P1 — "your day" is this pharmacist's shift: their hand-overs, their money by tender, their drawer. */
  const shift = useQuery({ queryKey: ["pharmacy", "summary", "mine"], queryFn: fetchMyShift, refetchInterval: 60_000, retry: false });
  /*
    Polled while in hand, because the server can change the ticket under the pharmacist — the pick
    reservation sweep cancels an abandoned pick after 30 minutes (E13) — and the screen must learn
    that from a read, not from the next write failing.
  */
  const ticket = useQuery({
    queryKey: ["pharmacy", "dispense", inHandId],
    queryFn: () => fetchDispense(inHandId ?? ""),
    enabled: inHandId !== null,
    refetchInterval: 15_000,
  });
  const namesOnScreen = useCallback((): string[] => {
    const people = [ticket.data?.patient, ...(queue.data ?? []).map((r) => r.patient)];
    return [...new Set(people.flatMap((p) => (p === undefined || p.name === null ? [] : [p.name])))];
  }, [ticket.data?.patient, queue.data]);
  const screenAnswer = useCallback((q: string): string | null => {
    const d = ticket.data;
    if (d === undefined || !/\b(ye|yeh|is|this|iska|iski)\b/i.test(q) || !/(batch|expir|एक्सपायर)/i.test(q)) return null;
    const items = d.lines.filter((l) => l.status === "open").flatMap((l) => {
      const b = l.pickedBatch ?? l.batches?.[0];
      return b == null ? [] : [t("pharmacyDesk.ask.batchItem", { name: l.dispensedMedicine?.brandName ?? l.rxLine.drug, batch: b.batchNo, expiry: b.expiryDate ?? "—" })];
    });
    return items.length === 0 ? null : t("pharmacyDesk.ask.onTicket", { items: items.join("; ") });
  }, [ticket.data, t]);
  const copilot = useCopilot({ terms: namesOnScreen, fallback: screenAnswer });
  /* An answer is shown when the server's reply lands — keyed on the round trip, so the same answer twice still shows. */
  const asking = useRef(false);
  useEffect(() => {
    if (asking.current && !copilot.busy) setSaid(copilot.answer);
    asking.current = copilot.busy;
  }, [copilot.busy, copilot.answer]);
  const ask = (q: string): void => {
    const local = screenAnswer(q);
    if (local !== null) setSaid(local);
    else copilot.ask(q);
  };
  const status = ticket.data?.status ?? null;
  /* The pharmacist's OWN drawer — every receipt needs it, not only cash (E21, measured). A 403 reads as closed. */
  const drawer = useQuery({ queryKey: ["billing", "session", "current"], queryFn: fetchCurrentSession, refetchInterval: 60_000, retry: false });
  /* The header's other precondition: may this login verify (Pharmacy Act 1948 §42)? A 404 (older server) says nothing. */
  const registration = useQuery({ queryKey: ["pharmacy", "pharmacists", "me"], queryFn: fetchMyRegistration, staleTime: 5 * 60_000, retry: false });
  /* Walk 2026-11-13 (#1055) — the add sheet names the person as the ticket will: by full name, not the login. */
  const fullName = useQuery({ queryKey: ["auth", "me", "full-name"], queryFn: fetchMyFullName, staleTime: 30 * 60_000, retry: false });
  /* Owner ruling 2026-10-02 — quick desk mode. Unread or failed reads as OFF: the desk as it was. */
  const settings = useQuery({ queryKey: ["pharmacy", "settings"], queryFn: fetchPharmacySettings, staleTime: 60_000, retry: false });
  const quick = settings.data?.quickDesk === true;
  /*
    OWNER RULING 2026-09-30 — the sale discount on the ticket in hand, from the bill's ⋯ sheet. It belongs to ONE
    dispense (a different ticket starts with none), prices the preview, and rides on the bill with its approval.
  */
  const [discountState, setDiscount] = useState<AppliedDiscount | null>(null);
  const discount = discountState !== null && discountState.dispenseId === inHandId ? discountState : null;
  /* Priced at batch grain, so only once collected; the last answer stays in the cache after hand-over. */
  const preview = useQuery({
    queryKey: ["pharmacy", "bill", inHandId, discount?.kind ?? null, discount?.value ?? null],
    queryFn: () => previewBill(inHandId ?? "", discount),
    enabled: inHandId !== null && (status === "picked" || status === "billed"),
    retry: false,
  });

  /*
    OWNER RULING 2026-09-30 — what was TAKEN is the invoice's own payable (the same read and key the bill rail
    uses), never the re-priced preview: a UPI bill took ₹33.60 where the preview's cash figure says ₹33.00.
  */
  const closing = useQuery({
    queryKey: ["pharmacy", "closing", inHandId],
    queryFn: () => fetchClosing(inHandId ?? ""),
    enabled: inHandId !== null && (status === "billed" || status === "handed_over"),
    retry: false,
  });
  const takenPaise = closing.data?.money?.netPayablePaise ?? null;

  const hold = useCallback((id: string): void => {
    setInHandId(id);
    noteDraftSaved(null);
    setCandidates(null);
    setNote(null);
    void navigate({ to: "/pharmacy/desk/$ticketId", params: { ticketId: id } });
  }, [navigate]);

  const clearDesk = useCallback((): void => {
    setInHandId(null);
    setCandidates(null);
    setError(null);
    setNote(null);
    setPaperFor(null);
    setRegisterFrom(null);
    void navigate({ to: "/pharmacy/desk" });
  }, [navigate]);

  /** Claim, then hold. A refusal that names a holder says so in the pharmacist's words (PD-1). */
  const take = useCallback(async (dispenseId: string, door: string, who: string): Promise<boolean> => {
    setError(null);
    try {
      await claimDispense(dispenseId, door, newIdempotencyKey());
      say(t("pharmacyDesk.log.claimed", { who }));
      await qc.invalidateQueries({ queryKey: ["pharmacy"] });
      return true;
    } catch (e) {
      const holder = heldBy(e);
      const text = holder !== null ? t("pharmacyDesk.heldBy", { name: holder })
        : sealedRefusal(e) ? t("pharmacyDesk.sealedRefused")
          : pharmacyErrorText(e, t);
      setError(text);
      say(text, "err");
      await qc.invalidateQueries({ queryKey: ["pharmacy", "queue"] });
      return false;
    }
  }, [qc, t]);

  const find = useCallback(async (q: string): Promise<void> => {
    setError(null); setNote(null); setCandidates(null); setPaperFor(null); setRegisterFrom(null);
    let r: WireFindResult;
    try { r = await findAtCounter(q); } catch (e) { setError(pharmacyErrorText(e, t)); return; }
    if (r.kind === "patients") { setCandidates(r.patients); return; }
    if (r.kind === "none") {
      if (r.reason === "restricted") { setError(t("pharmacyDesk.sealedRefused")); return; }
      const key = r.reason === "qr_invalid" ? "qrInvalid" : r.reason === "no_prescription_today" ? "noRx" : "notFound";
      /* 2026-10-02 — today's ticket already handed over: say THAT, and offer a fresh paper prescription. */
      setNote(t(`pharmacyDesk.find.${key === "noRx" && r.lastDispenseId !== undefined ? "doneToday" : key}`));
      if (r.reason === "no_prescription_today" && r.patient !== undefined) {
        setPaperFor({
          id: r.patient.id, uhid: r.patient.uhid, label: whoLabel({ ...r.patient, restricted: false }),
          ...(r.lastDispenseId === undefined ? {} : { lastDispenseId: r.lastDispenseId }),
          ...(r.balanceDispenseId === undefined ? {} : { balanceDispenseId: r.balanceDispenseId }),
        });
        /* Quick desk mode: found with nothing in the system → straight to the medicines, no door to press — unless a balance is owed (spec #1046 D6). */
        if (quick && r.balanceDispenseId === undefined) { setNote(null); setOverlay("paper"); }
      }
      if (r.reason === "not_found" && r.door === "uhid") setRegisterFrom(q.trim());
      return;
    }
    const d = r.dispense;
    if (d.status === "queued") {
      if (!(await take(d.id, r.door, d.patient.alias ?? d.patient.name ?? d.patient.uhid))) return;
    }
    hold(d.id);
  }, [hold, quick, t, take]);

  /* A ticket already yours opens without a second claim — the server would refuse it, naming you. */
  const openInTab = useCallback(async (dispenseId: string, who: string, mine: boolean): Promise<void> => {
    if (mine || await take(dispenseId, "token", who)) window.open(`/pharmacy/desk/${dispenseId}`, "_blank", "noopener");
  }, [take]);

  const takeHere = useCallback(async (dispenseId: string, who: string, claimed: boolean): Promise<void> => {
    if (claimed || await take(dispenseId, "token", who)) hold(dispenseId);
  }, [hold, take]);

  const settle = useCallback((d: WireDispense): void => {
    qc.setQueryData(["pharmacy", "dispense", d.id], d);
    void qc.invalidateQueries({ queryKey: ["pharmacy", "queue"] });
    void qc.invalidateQueries({ queryKey: ["pharmacy", "summary"] });
  }, [qc]);

  /**
   * PD-4 — the last settle: verify (skipped when a previous attempt got that far) and then pick. A
   * refusal that names a line is handed back ON that line; the ticket is re-read either way, because
   * a verify that succeeded before a pick that failed has changed the ticket (it now has a number).
   */
  const collect = useCallback(async (verify: VerifyLine[] | null, pick: PickLine[]): Promise<CollectResult> => {
    if (inHandId === null) return { ok: false, lineErrors: {}, message: null };
    setBusy(true);
    try {
      if (verify !== null) {
        const v = await verifyDispense(inHandId, verify, newIdempotencyKey());
        settle(v);
        say(t("pharmacyDesk.log.verified", { no: v.dispenseNo ?? "" }));
      }
      const p = await pickDispense(inHandId, pick, newIdempotencyKey());
      settle(p);
      /* PD-7 C6 — the hold is said by its END, the time the strips go back on the shelf by themselves. */
      const held = p.lines.filter((l) => l.pickedBatch != null && l.splitFromLineIdx == null).length;
      const until = heldUntil(p.pickedAt);
      say(until === null ? t("pharmacyDesk.log.collected", { count: held }) : t("pharmacyDesk.log.collectedUntil", { count: held, time: until }));
      return { ok: true };
    } catch (e) {
      await qc.invalidateQueries({ queryKey: ["pharmacy", "dispense", inHandId] });
      const text = pharmacyErrorText(e, t);
      say(text, "err");
      return { ok: false, lineErrors: lineErrorsOf(e, text), message: text };
    } finally {
      setBusy(false);
    }
  }, [inHandId, qc, settle, t]);

  /* GAP A3b — the whole bill on the owner's granted credit; billing re-checks the grant against this dispense and amount. */
  const billOnCredit = useCallback(async (credit: { reason: string; approvalId: string }): Promise<void> => {
    if (inHandId === null) return;
    setBusy(true); setBillError(null);
    try {
      const d = await billDispense(inHandId, { tenders: [], credit, ...discountBody(discount) }, keyFor("bill", inHandId));
      moneyKeys.current.delete(`bill:${inHandId}`);
      setJustBilled(d.id);
      settle(d);
      say(t("pharmacyDesk.log.billedOnCredit"));
    } catch (e) {
      answered("bill", inHandId, e);
      const text = e instanceof ApiError ? pharmacyErrorText(e, t) : t("pharmacyDesk.bill.networkRetry");
      setBillError(text);
      say(text, "err");
      await qc.invalidateQueries({ queryKey: ["pharmacy", "dispense", inHandId] });
    } finally {
      setBusy(false);
    }
  }, [discount, inHandId, qc, settle, t]);

  const takeMoney = useCallback(async (tenders: Tender[], changePaise: number, creditPaise = 0): Promise<void> => {
    if (inHandId === null) return;
    setBusy(true); setBillError(null);
    try {
      const d = await billDispense(inHandId, { tenders, ...(tenders.length === 0 && creditPaise === 0 ? { free: true as const } : {}), ...(changePaise > 0 ? { changeGivenPaise: changePaise } : {}), ...(creditPaise > 0 ? { useCreditPaise: creditPaise } : {}), ...discountBody(discount) }, keyFor("bill", inHandId));
      moneyKeys.current.delete(`bill:${inHandId}`);
      setJustBilled(d.id);
      settle(d);
      /* what was BILLED: a cash tender is the note handed over, so the change comes off it */
      const total = tenders.reduce((n, x) => n + x.amountPaise, 0) - changePaise;
      say(creditPaise > 0
        ? t("pharmacyDesk.log.billedWithCredit", { credit: rupees(creditPaise), amount: rupees(total), modes: tenders.length === 0 ? "—" : tenders.map((x) => x.mode).join(" + ") })
        : t("pharmacyDesk.log.billed", { amount: rupees(total), modes: tenders.map((x) => x.mode).join(" + ") }));
    } catch (e) {
      answered("bill", inHandId, e);
      const text = e instanceof ApiError ? pharmacyErrorText(e, t) : t("pharmacyDesk.bill.networkRetry");
      setBillError(text);
      say(text, "err");
      await qc.invalidateQueries({ queryKey: ["pharmacy", "dispense", inHandId] });
    } finally {
      setBusy(false);
    }
  }, [discount, inHandId, qc, settle, t]);

  /* Spec #1073 — "Received" on the UPI QR the bill column showed: billed through the QR, one UPI tender of its amount. */
  const upiReceived = useCallback(async (qr: WireUpiQr, body: UpiQrBill & { refText: string }): Promise<string | null> => {
    if (inHandId === null) return null;
    setBusy(true); setBillError(null);
    try {
      const d = await confirmDispenseUpi(inHandId, qr.id, body, keyFor(`upi:${qr.id}`, inHandId));
      moneyKeys.current.delete(`upi:${qr.id}:${inHandId}`);
      setJustBilled(d.id);
      settle(d);
      say(t("pharmacyDesk.log.billed", { amount: rupees(qr.amountPaise + qr.cashPaise), modes: qr.cashPaise > 0 ? "cash + upi" : "upi" }));
      return null;
    } catch (e) {
      answered(`upi:${qr.id}`, inHandId, e);
      const text = e instanceof ApiError ? pharmacyErrorText(e, t) : t("pharmacyDesk.bill.networkRetry");
      setBillError(text);
      say(text, "err");
      await qc.invalidateQueries({ queryKey: ["pharmacy", "dispense", inHandId] });
      return pharmacyErrorCode(e);
    } finally {
      setBusy(false);
    }
  }, [inHandId, qc, settle, t]);

  const handOver = useCallback(async (identity: HandoverIdentity | null, controlled?: ControlledHandover): Promise<void> => {
    if (inHandId === null) return;
    setBusy(true); setHandOverError(null);
    try {
      const d = await handOverDispense(inHandId, identity, keyFor("handover", inHandId), controlled);
      moneyKeys.current.delete(`handover:${inHandId}`);
      settle(d);
      /* Walk 2026-11-13 — the closing read while the ticket was only paid has no hand-over in it ("P-1 closed —."): read it again. */
      void qc.invalidateQueries({ queryKey: ["pharmacy", "closing", d.id] });
      setJustHandedOver(d.id);
      say(t("pharmacyDesk.log.handedOver", { who: d.patient.alias ?? d.patient.name ?? d.patient.uhid }));
    } catch (e) {
      answered("handover", inHandId, e);
      /* The walk of 2026-09-30: the server answers one code for a wrong token AND for wrong phone digits,
         so the sentence follows the method the pharmacist chose, never the one they did not. */
      const text = pharmacyErrorCode(e) === "identity_mismatch" && identity?.via === "token"
        ? t("pharmacyDesk.handover.tokenMismatch")
        : pharmacyErrorText(e, t);
      setHandOverError(text);
      say(text, "err");
    } finally {
      setBusy(false);
    }
  }, [inHandId, qc, settle, t]);

  /*
    Spec #1046 D6 — "rest tomorrow": the balance of a handed-over ticket opens as a NEW ticket for the owed
    quantities only, and is taken here at once (the claim lays out exactly those lines).
  */
  const openBalance = useCallback(async (sourceId: string): Promise<void> => {
    setError(null);
    try {
      const d = await openBalanceDispense(sourceId);
      const who = d.patient.alias ?? d.patient.name ?? d.patient.uhid;
      say(t("pharmacyDesk.balance.opened", { who }));
      setPaperFor(null);
      if (await take(d.id, "uhid", who)) hold(d.id);
    } catch (e) {
      const text = pharmacyErrorText(e, t);
      setError(text);
      say(text, "err");
    }
  }, [hold, t, take]);

  /* E27 — a draft keeps the claim and whatever is held; the sentence names the deadline. */
  /*
    It makes no server call because none is needed: the claim IS the draft (the ticket stays this
    pharmacist's, and a collected one keeps its strips until the hold ends). What was missing was the
    SAYING of it — the owner pressed it and saw the desk empty. So the desk says which ticket was
    saved, what was kept, and where to find it; the line shows it first as "your draft · resume".
  */
  const draft = useCallback((): void => {
    const d = ticket.data;
    const until = heldUntil(d?.pickedAt ?? null);
    /* E13 — a hold already over keeps nothing but the claim, and the log says only that. */
    const claimOnly = until === null || holdEnded(d?.pickedAt ?? null, new Date());
    say(claimOnly ? t("pharmacyDesk.log.draftClaimOnly") : t("pharmacyDesk.log.draftHeld", { time: until }), "warn");
    const label = d === undefined ? "" : (ticketLabel(d.dispenseNo, istToday(), i18n.language) ?? whoLabel(d.patient));
    clearDesk();
    noteDraftSaved(claimOnly ? t("pharmacyDesk.draftSaved.claimOnly", { ticket: label }) : t("pharmacyDesk.draftSaved.held", { ticket: label, time: until }));
  }, [clearDesk, i18n.language, t, ticket.data]);

  /* FD-31 / E28 — the cross-confirmation, asked for when the ticket is opened rather than at the till. */
  const confirmSlip = useCallback(async (): Promise<void> => {
    if (inHandId === null) return;
    setError(null);
    try {
      await confirmDispenseSlip(inHandId);
      await qc.invalidateQueries({ queryKey: ["pharmacy", "dispense", inHandId] });
      say(t("pharmacyDesk.log.slipConfirmed"));
    } catch (e) {
      const text = pharmacyErrorText(e, t);
      setError(text);
      say(text, "err");
    }
  }, [inHandId, qc, t]);

  const decline = useCallback(async (lineIdx: number, reason: string, reasonCode?: DeclineReasonCode): Promise<boolean> => {
    if (inHandId === null) return false;
    setError(null);
    try {
      const d = await declineLine(inHandId, lineIdx, reason, reasonCode);
      settle(d);
      /* Spec #1046 D2 — a line dropped at the bill: the preview re-totals without it. */
      if (d.status === "picked") void qc.invalidateQueries({ queryKey: ["pharmacy", "bill", inHandId] });
      /* Spec #1064 — "not in stock" is recorded as asked for (and raises the short book) by the server, in the decline. */
      if (reasonCode === "not_in_stock") void qc.invalidateQueries({ queryKey: ["pharmacy", "short-book"] });
      say(t(reasonCode === "not_in_stock" ? "pharmacyDesk.log.declinedAsked" : "pharmacyDesk.log.declined", { line: lineIdx + 1, reason }), "warn");
      return true;
    } catch (e) {
      const text = pharmacyErrorText(e, t);
      setError(text);
      say(text, "err");
      return false;
    }
  }, [inHandId, qc, settle, t]);

  /* PD-D6 — the keys this desk draws, and no others. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        if (overlay !== null) { setOverlay(null); return; }
        /* Esc in a field lets go of the field; a second Esc clears the desk. A half-ticked ticket is
           one keystroke from being thrown away otherwise. */
        if (typingIn(e.target)) { (e.target as HTMLElement).blur(); return; }
        if (inHandId !== null || candidates !== null) clearDesk();
        return;
      }
      if (e.key === "F8") { e.preventDefault(); palette?.open(); return; }
      if (typingIn(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "q" || e.key === "Q") { e.preventDefault(); setOverlay((o) => (o === "queue" ? null : "queue")); return; }
      /* PARITY P1 — `N`: note a shortage. One field, prefilled with the drug of the line in hand. */
      if ((e.key === "n" || e.key === "N") && document.querySelector("[role=dialog]") === null) { e.preventDefault(); setOverlay("short"); return; }
      /* `S` exists only where there is paper to see: a ticket typed from the doctor's slip. */
      if ((e.key === "s" || e.key === "S") && ticket.data?.transcribedBy != null && !quick) { e.preventDefault(); setOverlay("slip"); }
      /* Owner 2026-11-13 — `P`, the find stage's "paper prescription" pill (Desk One's row): open for the patient found. */
      if ((e.key === "p" || e.key === "P") && inHandId === null && paperFor !== null && document.querySelector("[role=dialog]") === null) { e.preventDefault(); setOverlay("paper"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [candidates, clearDesk, inHandId, overlay, palette, paperFor, quick, ticket.data?.transcribedBy]);

  const rows = queue.data ?? [];
  /* Walk 2026-11-13 (#1055) — the header's chip counts what the line counts (one source: the queue the line lists), so
     "0 waiting" never stands beside a line holding a ticket; the gold says one is free to take. */
  const waiting = rows.filter((r) => r.status === "queued" && holdOf(r, me).kind === "free").length;
  const inHand = ticket.data ?? null;
  /*
    SPEC #1055 D3/D4 — the bill column opens only when a ticket of MINE has every line settled and something to bill
    (collected: `picked`), and stays through the payment until the hand-over (`billed`); then the desk is two columns.
  */
  const billing = inHand !== null && !heldByAnother(inHand, me) && (inHand.status === "picked" || inHand.status === "billed");
  /* Walk 2026-11-13 — an earlier day's ticket says its day ("P-3 · 13 Nov"): yesterday's P-3 is not today's. */
  const inHandLabel = inHand === null ? null : ticketLabel(inHand.dispenseNo, istToday(), i18n.language);

  /*
    ═══ WALK 2026-10-14 — THE DESK ON A PHONE (≤900 px) ═══

    At 390 px the three desktop columns stayed side by side: the work column wrapped one word per
    line and the line was cut off at the edge. Layout only, after Desk One's phone desk: the header
    keeps the wordmark and the waiting count and moves the rest into a Menu; the patient in hand is
    a strip on top that opens the full record; the ticket, the line (or the bill) and, with nobody
    in hand, the day sit behind tabs. Every pane stays mounted, so nothing typed is lost on a switch.
    jsdom has no `matchMedia`, so every suite renders the wide desk and its DOM is unchanged.
  */
  const phone = useMedia("(max-width: 900px)");
  const [menuOpen, setMenuOpen] = useState(false);
  const [stripOpen, setStripOpen] = useState(false);
  const [phoneTab, setPhoneTab] = useState<"work" | "side" | "day">("work");
  /* A new ticket in hand starts folded, on its work. */
  useEffect(() => { setStripOpen(false); setPhoneTab("work"); }, [inHandId]);

  const brandEl = (
    <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
      <div style={{ width: 10, height: 10, borderRadius: 2, background: "var(--green)", transform: "rotate(45deg)" }} />
      <span className="mo" style={{ fontSize: 12.5, fontWeight: 700, letterSpacing: ".08em" }}>{t("pharmacyDesk.wordmark")}</span>
    </div>
  );
  const crumbEl = (
    <span style={{ fontSize: 12.5, color: "var(--dim)" }}>
      {t("pharmacyDesk.where")} · <strong style={{ color: "var(--ink)", fontWeight: 600 }}>{username ?? t("pharmacyDesk.thisDesk")}</strong>
    </span>
  );
  const quickEl = quick ? <span className="pill gd" style={{ height: 22 }} data-testid="desk-quick-mode">{t("pharmacyDesk.header.quickMode")}</span> : null;
  const registeredEl = registration.data === undefined || (quick && registration.data.registration === null) ? null : registration.data.registration === null ? (
    <span className="pill rd" style={{ height: 22 }} data-testid="desk-registered">{t("pharmacyDesk.header.notRegistered")}</span>
  ) : (
    <span className="pill on" style={{ height: 22 }} data-testid="desk-registered" title={registration.data.registration.council}>
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M7 11V8a5 5 0 0110 0v3M5 11h14v10H5z" /></svg>
      {t("pharmacyDesk.header.registered", { no: registration.data.registration.registrationNo })}
    </span>
  );
  const drawerEl = drawer.isPending ? null : drawer.data?.session?.status === "open" ? (
    <span className="pill" style={{ height: 22 }} data-testid="desk-drawer">
      {t("pharmacyDesk.header.drawerOpen", { float: `₹${(drawer.data.session.openingFloatPaise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}` })}
    </span>
  ) : (
    <span data-testid="desk-drawer" style={{ display: "inline-flex" }}>
      <button type="button" className="pill gd" style={{ height: 22 }} onClick={() => void navigate({ to: "/billing/session" })}>{t("pharmacyDesk.header.noDrawer")}</button>
    </span>
  );
  const laneEl = <span className="pill">PHARM-OPD</span>;
  // #787 (IP counter) — the IP-charge mode: the sale goes on an admitted patient's running bill, not the drawer.
  const ipChargeEl = can("ipd.emar.issue") ? (
    <button type="button" className="pill" style={{ height: 24 }} data-testid="desk-ip-charge" onClick={() => setOverlay("ipcharge")}>{t("ipCharge.open")}</button>
  ) : null;
  const clockEl = <span className="mo" style={{ fontSize: 11.5, color: "var(--faint)", letterSpacing: ".04em" }}>{istDateLabel(new Date(), i18n.language.startsWith("hi") ? "hi-IN" : "en-IN")} · {clock}</span>;
  const waitingEl = (
    <button
      className={waiting > 0 ? "pill gd" : "pill"}
      style={{ height: 24 }}
      data-testid="desk-waiting"
      onClick={() => setOverlay("queue")}
    >
      {t("pharmacyDesk.inLineChip", { count: rows.length })} <span className="kb">Q</span>
    </button>
  );
  // #1066 — the day's blind count: "Count 3 of 10". Opens a sheet; never stands in the way of a ticket.
  const cycleEl = <CyclePill day={cycleDay.data} onOpen={() => setOverlay("cycle")} />;
  const commandEl = palette === null ? null : (
    <button className="pill" style={{ height: 24, borderColor: "var(--ink)" }} onClick={() => palette.open()}>
      {t("pharmacyDesk.command")} <span className="kb">F8</span>
    </button>
  );
  const dossierEl = <Dossier inHand={inHand} me={me} summary={summary.data ?? null} shift={shift.data ?? null} queued={rows.length} onClear={clearDesk} paletteBound={palette !== null} />;
  const lineEl = (
    <QueueList
      rows={rows} me={me} now={now} inHandId={inHandId}
      onTake={(id, who, mine) => void takeHere(id, who, mine)}
      onOpenTab={(id, who, mine) => void openInTab(id, who, mine)}
    />
  );
  const billEl = billing && inHand !== null ? (
      <BillRail
        dispense={inHand}
        preview={preview.data ?? null}
        liveQty={liveQty !== null && liveQty.dispenseId === inHand.id ? liveQty.qty : null}
        previewError={preview.error === null ? null : pharmacyErrorText(preview.error, t)}
        drawerOpen={drawer.isPending ? null : drawer.data?.session?.status === "open"}
        busy={busy}
        error={billError}
        now={now}
        onTake={(tenders, change, credit) => void takeMoney(tenders, change, credit)}
        onCredit={(credit) => void billOnCredit(credit)}
        onUpiReceived={upiReceived}
        onDraft={draft}
        onOpenDrawer={() => void navigate({ to: "/billing/session" })}
        discount={discount}
        onDiscount={(d) => setDiscount(d === null ? null : { ...d, dispenseId: inHand.id })}
        /* Spec #1046 D3 — the bill prints when the money is taken; spec #1055 D4 — and says so here until the hand-over. */
        paper={inHand.status === "billed" ? <DonePaper dispenseId={inHand.id} autoPrint={justBilled === inHand.id} documents={["pharmacy_bill"]} /> : null}
      />
    ) : null;

  return (
    <div className="d1" data-lang={i18n.language.startsWith("hi") ? "hi" : "en"} data-seat="pharmacy-desk">
      <div className="frame">
        {phone ? (
          <div className="top top-compact" data-testid="desk-top">
            {brandEl}
            <div style={{ flexGrow: 1 }} />
            {waitingEl}
            <div className="d1-menu-wrap">
              <button
                className="pill d1-menu-btn"
                data-testid="desk-menu-toggle"
                aria-haspopup="true"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}
              >
                <span aria-hidden="true">☰</span> {t("pharmacyDesk.phone.menu")}
              </button>
              {menuOpen ? (
                <>
                  <div className="d1-menu-scrim" onClick={() => setMenuOpen(false)} />
                  <div className="d1-menu box" data-testid="desk-menu" onClick={() => setMenuOpen(false)}>
                    {crumbEl}
                    {cycleEl}
                    {quickEl}
                    {registeredEl}
                    {drawerEl}
                    {laneEl}
                    {ipChargeEl}
                    {commandEl}
                    {clockEl}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="top" data-testid="desk-top">
            {brandEl}
            <span style={{ color: "var(--line)" }}>/</span>
            {crumbEl}
            {quickEl}
            {registeredEl}
            {drawerEl}
            {laneEl}
            {ipChargeEl}
            <div style={{ flexGrow: 1 }} />
            {clockEl}
            {cycleEl}
            {waitingEl}
            {commandEl}
          </div>
        )}

        <div className={phone ? "pd-body phone" : undefined} style={{ display: "flex", flexGrow: 1, minHeight: 0 }}>
          {phone && inHand !== null ? (
            <div className="pd-strip-wrap">
              <button
                type="button"
                className="pd-strip"
                data-testid="desk-strip"
                aria-expanded={stripOpen}
                title={stripOpen ? t("pharmacyDesk.phone.hidePatient") : t("pharmacyDesk.phone.showPatient")}
                onClick={() => setStripOpen((v) => !v)}
              >
                <span className="pd-strip-av" aria-hidden="true">{initialsOf(inHand.patient)}</span>
                <span className="pd-strip-id">
                  <strong>{whoLabel(inHand.patient)}</strong>
                  <span className="mo">{inHand.patient.uhid}</span>
                  {/* An allergy is never folded away: it rides on the strip. */}
                  {inHand.allergies.length === 0 ? null : (
                    <span className="pill rd pd-strip-allergy" data-testid="desk-strip-allergy">
                      {t("pharmacyDesk.allergy", { substance: inHand.allergies.map((x) => x.substance).join(", ") })}
                    </span>
                  )}
                </span>
                {inHandLabel === null ? null : <span className="mo pd-strip-no">{inHandLabel}</span>}
                <span className="pd-strip-chev" aria-hidden="true">{stripOpen ? "▴" : "▾"}</span>
              </button>
              <div className="pd-strip-body" hidden={!stripOpen}>{dossierEl}</div>
            </div>
          ) : null}
          {phone ? (
            <div className="pd-tabs" role="tablist" aria-label={t("pharmacyDesk.wordmark")}>
              <button type="button" role="tab" aria-selected={phoneTab === "work"} onClick={() => setPhoneTab("work")}>{t("pharmacyDesk.phone.tabTicket")}</button>
              {/* Spec #1055 D6 — the Bill tab exists only when the bill column would; until then this tab is the line. */}
              <button type="button" role="tab" aria-selected={phoneTab === "side"} onClick={() => setPhoneTab("side")}>
                {billing ? t("pharmacyDesk.phone.tabBill") : t("pharmacyDesk.phone.tabLine")}
                {billing || rows.length === 0 ? null : <span className="mo pd-tab-n">{rows.length}</span>}
              </button>
              {inHand === null ? (
                <button type="button" role="tab" aria-selected={phoneTab === "day"} onClick={() => setPhoneTab("day")}>{t("pharmacyDesk.phone.tabDay")}</button>
              ) : null}
            </div>
          ) : null}

          {!phone ? dossierEl : inHand === null ? <div className="pd-pane" hidden={phoneTab !== "day"}>{dossierEl}</div> : null}

          <main data-testid="desk-ticket-panel" hidden={phone && phoneTab !== "work"} style={{ flexGrow: 1, minWidth: 0, overflowY: "auto", padding: "24px 30px 30px 30px" }}>
            {savedDraft === null || inHandId !== null ? null : (
              <div role="status" data-testid="desk-draft-saved" className="draft-saved">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }}><path d="M5 12l5 5L19 7" /></svg>
                <span style={{ flexGrow: 1 }}>{savedDraft}</span>
                <button type="button" aria-label={t("pharmacyDesk.draftSaved.dismiss")} onClick={() => noteDraftSaved(null)} style={{ color: "var(--dim)", fontSize: 15, lineHeight: "15px" }}>×</button>
              </div>
            )}
            <TicketPanel
              inHand={inHand}
              loading={inHandId !== null && ticket.isPending}
              loadError={ticket.error === null ? null : pharmacyErrorText(ticket.error, t)}
              me={me}
              candidates={candidates}
              error={error}
              note={note}
              busy={busy}
              onCollect={collect}
              onDecline={decline}
              handOverError={handOverError}
              takenLabel={takenPaise === null ? null : rupees(takenPaise)}
              onHandOver={(identity, controlled) => void handOver(identity, controlled)}
              quick={quick}
              onOpenSlip={() => setOverlay("slip")}
              queue={rows}
              onShowLine={() => setOverlay("queue")}
              onConfirmSlip={() => void confirmSlip()}
              onFind={(q) => void find(q)}
              paperDoor={paperFor === null ? null : {
                who: paperFor.label, onOpen: () => setOverlay("paper"),
                ...(paperFor.lastDispenseId === undefined ? {} : { onSeeLast: () => hold(paperFor.lastDispenseId as string) }),
                ...(paperFor.balanceDispenseId === undefined ? {} : { onBalance: () => void openBalance(paperFor.balanceDispenseId as string) }),
              }}
              registerDoor={registerFrom === null ? null : { onOpen: () => setOverlay("register") }}
              onTake={(id, who) => void takeHere(id, who, false)}
              onClear={clearDesk}
              autoPrint={inHand !== null && justHandedOver === inHand.id}
              labelsOnly={inHand !== null && justBilled === inHand.id}
              onOpenBalance={(id) => void openBalance(id)}
              onFocusDrug={setFocusedDrug}
              onLiveQty={onLiveQty}
              onDraft={draft}
              onAdded={(d) => {
                settle(d);
                /* A line added to a collected ticket is already held: the bill re-totals with it. */
                void qc.invalidateQueries({ queryKey: ["pharmacy", "bill", d.id] });
                const added = [...d.lines].reverse().find((l) => l.added != null && l.splitFromLineIdx == null);
                if (added !== undefined) say(t("pharmacyDesk.log.added", { drug: added.dispensedMedicine?.brandName ?? added.rxLine.drug }));
              }}
              onPaper={paperFor === null ? null : () => setOverlay("paper")}
              meName={fullName.data ?? username}
            />
            {/* Spec #1055 D1 — with nobody in hand the line is listed here, under the search (on a phone it keeps its tab). */}
            {!phone && inHandId === null ? lineEl : null}
          </main>
          {/* Spec #1055 D3/D4 — the bill column, only at billing and until the hand-over. */}
          {phone ? (
            <div className="pd-pane pd-side" hidden={phoneTab !== "side"}>
              {/* Walk 2026-11-13 — once paid, the Bill tab says where the hand-over is, and goes there. */}
              {inHand !== null && billing && inHand.status === "billed" ? (
                <div className="pd-paid-hint" data-testid="desk-paid-hint" role="status">
                  <span>{t("pharmacyDesk.phone.paidHint")}</span>
                  <button type="button" className="pri" style={{ height: 32 }} onClick={() => setPhoneTab("work")}>{t("pharmacyDesk.phone.toTicket")}</button>
                </div>
              ) : null}
              {billEl ?? lineEl}
            </div>
          ) : billEl}
        </div>

        <DeskDock log={log} said={said} busy={copilot.busy} onAsk={ask} onDismiss={() => setSaid(null)} draft={shortBookDraftOf(copilot.payload)} plan={purchasePlanOf(copilot.payload)} payPlan={paymentRunPlanOf(copilot.payload)} returnPlan={returnPlanOf(copilot.payload)} duplicates={duplicateItemsOf(copilot.payload)} onDraftDone={copilot.clearPayload} />
      </div>

      {overlay === "register" && registerFrom !== null ? (
        <RegisterSheet
          typed={registerFrom}
          onClose={() => setOverlay(null)}
          onDone={(p) => {
            setRegisterFrom(null);
            setNote(null);
            setPaperFor(p);
            say(t("pharmacyDesk.register.done", { who: p.label, uhid: p.uhid }));
            setOverlay("paper");
          }}
        />
      ) : null}
      {overlay === "paper" && paperFor !== null ? (
        <PaperRxSheet
          patient={paperFor}
          quick={quick}
          onClose={() => setOverlay(null)}
          onDone={(d) => {
            setOverlay(null);
            setPaperFor(null);
            say(t("pharmacyDesk.log.claimed", { who: paperFor.label }));
            void qc.invalidateQueries({ queryKey: ["pharmacy"] });
            hold(d.id);
          }}
        />
      ) : null}
      {overlay === "slip" && inHand !== null ? <SlipSheet dispense={inHand} onClose={() => setOverlay(null)} /> : null}
      {overlay === "ipcharge" ? <IpChargeSheet onClose={() => setOverlay(null)} /> : null}
      {overlay === "short" ? <ShortBookSheet prefill={inHand === null ? null : focusedDrug} dispenseId={inHandId} onClose={() => setOverlay(null)} /> : null}
      {overlay === "cycle" ? <CycleCountOverlay onClose={() => setOverlay(null)} /> : null}
      {overlay === "queue" ? (
        <QueueOverlay rows={rows} me={me} now={now} onOpen={(id, who, mine) => void openInTab(id, who, mine)} onResume={(id) => { setOverlay(null); hold(id); }} onClose={() => setOverlay(null)} />
      ) : null}
    </div>
  );
}

/** `detail.claimedByName` on a lost claim (PD-1) — the one refusal that should read as a name, not a code. */
function heldBy(e: unknown): string | null {
  if (pharmacyErrorCode(e) !== "dispense_not_in_state") return null;
  const body = (e as { body?: { detail?: { status?: unknown; claimedByName?: unknown } } }).body;
  const name = body?.detail?.claimedByName;
  return body?.detail?.status === "claimed" && typeof name === "string" ? name : null;
}

/**
 * The refusals that name a line — `detail.lineIdx` (short stock, a quantity, a scan, a batch) or the
 * allergy/interaction `hits` — as sentences on those lines. Anything else is the ticket's.
 */
function lineErrorsOf(e: unknown, text: string): Record<number, string> {
  const detail = (e as { body?: { detail?: { lineIdx?: unknown; hits?: unknown } } }).body?.detail;
  const out: Record<number, string> = {};
  if (typeof detail?.lineIdx === "number") out[detail.lineIdx] = text;
  if (Array.isArray(detail?.hits)) {
    for (const h of detail.hits as { lineIdx?: unknown }[]) if (typeof h.lineIdx === "number") out[h.lineIdx] = text;
  }
  return out;
}

/** PD-1 / E3 — a sealed record this reader may not open is refused as that, not as "not found". */
function sealedRefusal(e: unknown): boolean {
  if (pharmacyErrorCode(e) !== "permission_denied") return false;
  const body = (e as { body?: { detail?: { reason?: unknown } } }).body;
  return body?.detail?.reason === "patient_restricted";
}

/**
 * The dock, on pine (PD-D16). It carries what HAPPENED at this desk — every server answer with the
 * time it landed — and, since PD-7 C8, the ask box: `F2` focuses it (bound here, locally, as the
 * shared `AgentDock` binds it), and an answer is said IN FULL above the bar, never cut to a ticker.
 */
function DeskDock({ log, said, busy, onAsk, onDismiss, draft: agentDraft, plan, payPlan, returnPlan, duplicates, onDraftDone }: {
  log: readonly DeskLog[];
  said: string | null;
  busy: boolean;
  onAsk: (question: string) => void;
  onDismiss: () => void;
  /** PARITY P1 — the agent's short-book draft, confirmed on the card with one tap. */
  draft: ShortBookDraft | null;
  /** PARITY P2 — the agent's order plan ("order karo"), a card that opens the office. */
  plan: PurchasePlanCardData | null;
  /** PARITY P3 — the agent's payment-run plan ("payment run bana do"), a card that opens the office's pay side. */
  payPlan: PaymentRunCardData | null;
  /** PARITY P4 — the agent's return plan ("expiry return bana do"), a card that opens the office's returns side. */
  returnPlan: ReturnPlanCardData | null;
  /** PHARMACY P6 (hygiene) — the agent's possible duplicate items ("duplicate items dikhao"), a card that opens the office's items side. */
  duplicates: DuplicateItemsCardData | null;
  onDraftDone: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const latest = log[0];
  const [draft, setDraft] = useState("");
  const askRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "F2") return;
      e.preventDefault();
      askRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div style={{ flexShrink: 0, background: "var(--agent)", color: "var(--agent-fg)" }}>
      {agentDraft === null || agentDraft.alreadyOpen ? null : <DraftCard draft={agentDraft} onDone={onDraftDone} />}
      {plan === null ? null : <PurchasePlanCard plan={plan} onDone={onDraftDone} />}
      {payPlan === null ? null : <PaymentRunCard plan={payPlan} onDone={onDraftDone} />}
      {returnPlan === null ? null : <ReturnPlanCard plan={returnPlan} onDone={onDraftDone} />}
      {duplicates === null ? null : <DuplicateItemsCard plan={duplicates} onDone={onDraftDone} />}
      {/* The card IS the answer to a draft; saying it again above the bar is the same sentence twice. */}
      {said === null || (agentDraft !== null && !agentDraft.alreadyOpen) || plan !== null || payPlan !== null || returnPlan !== null || duplicates !== null ? null : (
        <div data-testid="desk-answer" style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "11px 18px", borderBottom: "1px solid #24413631" }}>
          <span style={{ flexGrow: 1, fontSize: 12.5, lineHeight: "18px" }}>{said}</span>
          <button onClick={onDismiss} aria-label={t("pharmacyDesk.ask.dismiss")} style={{ color: "var(--agent-dim)", fontSize: 15, lineHeight: "15px" }}>×</button>
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 13, height: 54, padding: "0 18px" }}>
        <span style={{ width: 8, height: 8, borderRadius: 99, background: "var(--mint)", flexShrink: 0 }} />
        <span className="tag" style={{ color: "var(--agent-dim)", flexShrink: 0 }}>{t("pharmacyDesk.dock")}</span>
        <span
          className="mo"
          data-testid="desk-ticker"
          style={{ fontSize: 11.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0, flexGrow: 1, color: latest?.kind === "err" ? "#f1a39b" : "var(--agent-fg)" }}
        >
          {latest === undefined ? t("pharmacyDesk.dockQuiet") : `${latest.at}  ${latest.text}`}
        </span>
        <form
          style={{ display: "flex", alignItems: "center", gap: 7, flexShrink: 0 }}
          onSubmit={(e) => { e.preventDefault(); const q = draft.trim(); if (q !== "") { onAsk(q); setDraft(""); } }}
        >
          <input
            ref={askRef}
            aria-label={t("pharmacyDesk.ask.label")}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={busy ? "…" : t("pharmacyDesk.ask.placeholder")}
            autoComplete="off"
            style={{ width: 290, height: 32, padding: "0 10px", borderRadius: 6, border: "1px solid #3a5a4e", background: "#0f2a22", color: "var(--agent-fg)", fontSize: 12.5 }}
          />
          <span className="kb" style={{ borderColor: "#3a5a4e", background: "transparent", color: "var(--agent-dim)" }}>F2</span>
        </form>
      </div>
    </div>
  );
}

/** True while the viewport matches `query`. jsdom has no `matchMedia`, so a suite renders the wide desk. */
function useMedia(query: string): boolean {
  const [hit, setHit] = useState(() => typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const on = (): void => setHit(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return hit;
}
