import { count, inArray, sql } from "drizzle-orm";
import { hasPermission } from "../../kernel/auth/permissions";
import { grnLines, vendors } from "../../kernel/db/schema";
import { MaterialsError, listGrns } from "../materials";
import { ADR_MANAGE_PERMISSION, ADR_SERIOUS_REPORT_DAYS, adrAwaitingPvpi, isSerious } from "./adr";
import { stewardToday } from "./antimicrobial";
import { COLDCHAIN_MANAGE_PERMISSION, COLDCHAIN_RECORD_PERMISSION, coldChainToday } from "./cold-chain";
import { istDateOf } from "./config";
import { INCIDENT_REVIEW_HOURS, INCIDENT_REVIEW_PERMISSION, incidentsAwaitingReview, isHarmCategory } from "./incidents";
import { CUSTODY_PERMISSION, LICENCES_PERMISSION } from "./controlled";
import { controlledToday } from "./controlled-office";
import { PharmacyError } from "./errors";
import { officePay, officeReturns, officeToday } from "./office";
import { ITEMS_APPROVE_PERMISSION, newItemsWaiting } from "./item-approval";
import { isTrialRegistration, listPharmacists } from "./pharmacists";
import { retailLicenceState } from "./retail";
import { TRAYS_CHECK_PERMISSION, TRAYS_MANAGE_PERMISSION, traysToday } from "./trays";
import type { AdrAwaitingPvpi } from "./adr";
import type { StewardToday } from "./antimicrobial";
import type { ColdChainToday } from "./cold-chain";
import type { IncidentAwaitingReview } from "./incidents";
import type { ControlledToday } from "./controlled-office";
import type { TraysToday } from "./trays";
import type { OfficePay, OfficeReturns, OfficeToday } from "./office";
import type { PharmacistView } from "./pharmacists";
import type { RetailLicenceState } from "./retail";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * ═══ PHARMACY GAP-CLOSURE B2 — THE OFFICE'S ONE "NEEDS YOU TODAY" LIST ═══
 *
 * The office board (owner-approved, 28 Sep) replaces seven tabs with one unfiltered list, most urgent
 * first: buying, paying, returns, stock, law and people. This FEDERATES — it owns no data and writes
 * nothing. Every side is the read the office already makes:
 *
 *   BUY    `officeToday`     — orders awaiting THIS person's approval, overdue, drafts, to receive, shortages
 *   PAY    `officePay`       — bills held for match, overdue and due-this-week payables (MSME first), runs
 *                              awaiting the owner's authorisation
 *   RETURN `officeReturns`   — credit notes awaited on dispatched returns, write-offs awaiting approval or
 *                              ready to post, open recalls, rate claims sent 30 days ago with no credit note (#1072)
 *   STOCK  `officeReturns`'s expiry list; materials' GRNs at `gate_qc` (the opening-stock sheet's included,
 *                              challan `OPENING/…`); `coldChainToday` (stage D3 — a fridge excursion still open,
 *                              red; a fridge whose 09:00 or 17:00 IST reading was missed today, amber); `traysToday`
 *                              (stage D4 — a deficient emergency tray not restocked, red; its daily check missed after
 *                              10:00 IST, its monthly full check missed after the 7th, tray stock inside 30 days, amber);
 *                              new drug items waiting for approval past 24 h (#1069, one row, tier 3)
 *   LAW    `retailLicenceState` (Form 20/21 missing, lapsed or inside 30 days) and `controlledToday` (the
 *                              cabinet's licences, check and acts); `adrAwaitingPvpi` (stage D1 — an ADR not yet
 *                              sent to PvPI, red once a serious one is past PvPI's 15 days);
 *                              `incidentsAwaitingReview` (stage D2 — a medication error or near miss not yet
 *                              reviewed, red at NCC MERP E or above once 24 hours old, amber otherwise)
 *   PEOPLE `listPharmacists` — a TRIAL-* registration, one inside 30 days, or one that has lapsed
 *
 * ═══ A SIDE THE PERSON MAY NOT READ IS ABSENT, NOT A REFUSAL ═══
 *
 * Each side is read only when the actor holds the grant its own route asks (`materials.po.raise` for
 * `/pharmacy/office/today`, `materials.bills.manage` for `/pay`, …), and a `permission_denied` from inside
 * the read (the materials readers check again) drops that side too. So the route itself needs no grant of
 * its own: somebody with none of them gets an empty list, never a 403 that hides the sides they do hold.
 *
 * ═══ CODES, NOT COPY ═══
 *
 * The office's reads return data and let the screen say it (`controlledToday.needsYou` is `{ key, params }`),
 * so a row here is a `kind` + `params`, a clock, facts and a ref; the screen renders the title, the sub-line,
 * the why and the two acts from `pharmacyOffice.today.need.<kind>.*` in the operator's language.
 *
 * ═══ THE RANKING ═══
 *
 * `tier` then `key` then `id`. Law lapsed or missing, a serious ADR past PvPI's 15 days, a harmful (E–I)
 * medication incident unreviewed past 24 hours, a fridge excursion still open, a deficient emergency tray not
 * restocked, and no antimicrobial steward appointed
 * while restricted products exist (0); law lapsing —
 * the retail licence, a cabinet licence, a pharmacist's registration, a serious ADR inside its 15 days (1,
 * fewest days first); money deadlines — overdue payables and MSME
 * bills due this week (2); what waits on this person's decision — a PO, a payment run, a recall, any other
 * unreviewed medication incident, a steward approval waiting past 4 hours (3); held
 * bills, overdue orders, the cabinet's day, a fridge reading missed today, a tray check missed (4); credit notes and write-offs to post, other bills due, an ADR
 * that is not serious still to send (5);
 * expiry (a tray's included) and write-offs with the MS (6); pharmacists on a trial number (7); GRNs waiting for QC (8);
 * drafts, orders to receive and the short book (9).
 */
export const NEED_SOURCES = ["BUY", "PAY", "RETURN", "STOCK", "LAW", "PEOPLE"] as const;
export type NeedSource = (typeof NEED_SOURCES)[number];
export type NeedTone = "rd" | "gd" | "on" | "no";

/**
 * The row's clock. `days_left` counts down to a line; `days_late` / `days_ago` count up; `waited` is
 * minutes since it was put in front of somebody; the rest carry no number.
 */
export type NeedClock = {
  code: "days_left" | "days_late" | "days_ago" | "waited" | "window" | "today" | "open" | "draft" | "lapsed" | "missing";
  n?: number;
  tone: NeedTone;
};

/** One fact in the lane. `k` is an i18n key under `pharmacyOffice.today.fact`, or the text itself when `raw`. */
export type NeedFact = { k: string; raw?: true; v: string | number; as: "text" | "money" | "date" | "count" };

export type NeedRef = {
  kind:
    | "po" | "purchasePlan" | "grnDesk" | "bill" | "run" | "payRun" | "return" | "writeoff" | "recall" | "returnPlan" | "rateClaim"
    | "grn" | "retailLicence" | "cabinet" | "pharmacist" | "adr" | "incident" | "coldUnit" | "coldExcursion" | "steward" | "tray"
    | "newItems";
  id: string | null;
};

export type NeedRow = {
  id: string;
  source: NeedSource;
  kind: string;
  params: Record<string, string | number>;
  clock: NeedClock;
  ref: NeedRef;
  facts: NeedFact[];
  tier: number;
};

/** What the copilot has drafted or would draft now — the same planners the office's cards read. */
export type NeedsCopilot = {
  po: OfficeToday["plan"] | null;
  pay: OfficePay["plan"] | null;
  returns: OfficeReturns["plan"] | null;
};

export type OfficeNeeds = {
  rows: NeedRow[];
  /** The sides this person was shown (a side with nothing today is still listed). */
  sides: NeedSource[];
  /** The header's money pill: accepted bills due in the plan's week and overdue; null without the pay side. */
  money: { dueThisWeekPaise: number; overduePaise: number; msmeDueThisWeek: number } | null;
  copilot: NeedsCopilot;
};

export type GrnAtQc = {
  id: string; grnNo: string; challanNo: string; vendorName: string; lines: number; createdAt: string;
};

/** Everything the list is built from; a `null` side was not read (no grant). */
export type NeedInputs = {
  buy: OfficeToday | null;
  pay: OfficePay | null;
  returns: OfficeReturns | null;
  grns: GrnAtQc[] | null;
  retail: RetailLicenceState | null;
  cabinet: ControlledToday | null;
  pharmacists: PharmacistView[] | null;
  /** Stage D1 — ADR reports neither sent to PvPI nor closed; read under `pharmacy.adr.manage`. */
  adr: AdrAwaitingPvpi[] | null;
  /** Stage D2 — medication incidents neither reviewed nor closed; read under `pharmacy.incidents.review`. */
  incidents: IncidentAwaitingReview[] | null;
  /** Stage D3 — open fridge excursions and today's missed readings; read under `pharmacy.coldchain.record` or `.manage`. */
  cold: ColdChainToday | null;
  /**
   * Stage D5 — the antimicrobial steward: nobody appointed, and approvals waiting past 4 h; read under
   * `pharmacy.licences.manage`, the in-charge's grant for what the law needs in place before a drug may leave.
   */
  steward: StewardToday | null;
  /**
   * Stage D4 — the emergency trays: a daily check missed, a deficient tray not restocked, tray stock expiring, a
   * monthly full check missed; read under `pharmacy.trays.check` or `.manage`.
   */
  trays: TraysToday | null;
  /**
   * #1069 — new drug items waiting for approval longer than `NEW_ITEM_NEEDS_HOURS` (24 h), oldest first; read under
   * `pharmacy.items.approve`, the in-charge's and the materials head's grant to decide them.
   */
  newItems?: { itemId: string; code: string; name: string; askedAt: string }[] | null;
};

const DAY = 86_400_000;
const days = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const minutesSince = (iso: string | null, now: Date): number =>
  iso === null ? 0 : Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 60_000));
const daysSince = (iso: string | null, now: Date): number => (iso === null ? 0 : Math.max(0, days(istDateOf(new Date(iso)), istDateOf(now))));

export const LAW_NOTICE_DAYS = 30;
const FACT_BILLS = 5;

type Ranked = NeedRow & { key: number };

/** The list, from what was read. Pure: the ranking and every row's shape are decided here. */
export function buildNeeds(input: NeedInputs, now: Date): OfficeNeeds {
  const today = istDateOf(now);
  const out: Ranked[] = [];
  const push = (r: Omit<Ranked, "facts"> & { facts?: NeedFact[] }): void => { out.push({ facts: [], ...r }); };

  // ── LAW: the retail licence (Form 20/21) ──
  const retail = input.retail;
  if (retail !== null && retail.state !== "no_store") {
    const l = retail.licence;
    const facts: NeedFact[] = l === null ? [] : [
      { k: "form20", v: l.form20No, as: "text" }, { k: "form21", v: l.form21No, as: "text" },
      { k: "validTo", v: l.validTo, as: "date" }, { k: "pharmacistInCharge", v: l.pharmacistInCharge, as: "text" },
    ];
    const ref: NeedRef = { kind: "retailLicence", id: l?.id ?? null };
    if (retail.state === "missing") {
      push({ id: "law:retail", source: "LAW", kind: "retail_licence_missing", params: {}, clock: { code: "missing", tone: "rd" }, ref, tier: 0, key: 0 });
    } else if (retail.state === "lapsed" || retail.state === "not_yet_valid") {
      push({ id: "law:retail", source: "LAW", kind: `retail_licence_${retail.state}`, params: { form20: l!.form20No, until: l!.validTo, from: l!.validFrom },
        clock: { code: "lapsed", tone: "rd" }, ref, facts, tier: 0, key: 0 });
    } else if (retail.daysLeft !== null && retail.daysLeft <= LAW_NOTICE_DAYS) {
      push({ id: "law:retail", source: "LAW", kind: "retail_licence_lapsing", params: { form20: l!.form20No, until: l!.validTo, days: retail.daysLeft },
        clock: { code: "days_left", n: retail.daysLeft, tone: "rd" }, ref, facts, tier: 1, key: retail.daysLeft });
    }
  }

  // ── LAW: the controlled-drug cabinet — its licences, then the rest of its day ──
  const cabinet = input.cabinet;
  if (cabinet !== null) {
    for (const s of Object.values(cabinet.licences)) {
      const facts: NeedFact[] = s.licence === null ? [] : [
        { k: "licenceNo", v: s.licence.licenceNo, as: "text" }, { k: "form", v: s.licence.form, as: "text" },
        { k: "validTo", v: s.licence.validUntil, as: "date" }, { k: "responsible", v: s.licence.responsiblePerson, as: "text" },
      ];
      const base = { id: `law:cabinet:${s.kind}`, source: "LAW" as const, ref: { kind: "cabinet" as const, id: s.licence?.id ?? null }, facts };
      if (s.state === "missing") push({ ...base, kind: "cabinet_licence_missing", params: { licence: s.kind }, clock: { code: "missing", tone: "rd" }, tier: 0, key: 0 });
      else if (s.state !== "current") {
        push({ ...base, kind: `cabinet_licence_${s.state}`, params: { licence: s.kind, until: s.licence?.validUntil ?? "" }, clock: { code: "lapsed", tone: "rd" }, tier: 0, key: 0 });
      } else if (s.renewalDue && s.daysLeft !== null) {
        push({ ...base, kind: "cabinet_licence_renewal", params: { licence: s.kind, until: s.licence?.validUntil ?? "", days: s.daysLeft },
          clock: { code: "days_left", n: s.daysLeft, tone: s.daysLeft <= LAW_NOTICE_DAYS ? "rd" : "gd" }, tier: 1, key: s.daysLeft });
      }
    }
    for (const n of cabinet.needsYou) {
      if (n.key.startsWith("licence_")) continue; // the licences are rows of their own, above
      push({ id: `law:cabinet:${n.key}`, source: "LAW", kind: `cabinet_${n.key}`, params: n.params,
        clock: n.key === "checkNotDone" ? { code: "today", tone: "gd" } : { code: "open", tone: n.key === "discrepancies" ? "rd" : "no" },
        ref: { kind: "cabinet", id: null }, tier: 4, key: n.key === "discrepancies" ? 0 : 1 });
    }
  }

  // ── LAW: adverse drug reactions not yet sent to PvPI (stage D1) — red once a serious one is past 15 days ──
  for (const a of input.adr ?? []) {
    const ago = daysSince(a.createdAt, now);
    const serious = isSerious(a.seriousness);
    const late = serious && ago > ADR_SERIOUS_REPORT_DAYS;
    const params = { no: a.no, seriousness: a.seriousness, drugs: a.suspects.slice(0, 3).join(" · "), days: ago };
    const facts: NeedFact[] = [
      { k: "adrNo", v: a.no, as: "text" }, { k: "seriousness", v: a.seriousness, as: "text" }, { k: "onset", v: a.onsetDate, as: "date" },
      ...a.suspects.slice(0, FACT_BILLS).map((d) => ({ k: "suspect", v: d, as: "text" as const })),
    ];
    const ref: NeedRef = { kind: "adr", id: a.id };
    if (late) {
      push({ id: `law:adr:${a.id}`, source: "LAW", kind: "adr_pvpi_overdue", params, clock: { code: "days_late", n: ago - ADR_SERIOUS_REPORT_DAYS, tone: "rd" }, ref, facts, tier: 0, key: -ago });
    } else if (serious) {
      const left = ADR_SERIOUS_REPORT_DAYS - ago;
      push({ id: `law:adr:${a.id}`, source: "LAW", kind: "adr_pvpi_serious", params, clock: { code: "days_left", n: left, tone: "gd" }, ref, facts, tier: 1, key: left });
    } else {
      push({ id: `law:adr:${a.id}`, source: "LAW", kind: "adr_pvpi", params, clock: { code: "days_ago", n: ago, tone: "no" }, ref, facts, tier: 5, key: -ago });
    }
  }

  // ── LAW: medication errors and near misses not yet reviewed (stage D2) — red at E or above past 24 h ──
  for (const m of input.incidents ?? []) {
    const waited = Math.max(0, Math.floor((now.getTime() - Date.parse(m.createdAt)) / 60_000));
    const late = isHarmCategory(m.category) && waited >= INCIDENT_REVIEW_HOURS * 60;
    const params = { no: m.no, category: m.category, kind: m.kind, type: m.type, stage: m.stage };
    const facts: NeedFact[] = [
      { k: "incidentNo", v: m.no, as: "text" }, { k: "category", v: m.category, as: "text" }, { k: "stage", v: m.stage, as: "text" },
    ];
    const ref: NeedRef = { kind: "incident", id: m.id };
    push({
      id: `law:incident:${m.id}`, source: "LAW", kind: late ? "incident_review_overdue" : "incident_review", params,
      clock: { code: "waited", n: waited, tone: late ? "rd" : "gd" }, ref, facts, tier: late ? 0 : 3, key: -waited,
    });
  }

  // ── PEOPLE: pharmacists' registrations ──
  for (const p of input.pharmacists ?? []) {
    if (!p.active) continue;
    const c = p.current;
    const ref: NeedRef = { kind: "pharmacist", id: p.userId };
    if (c === null) {
      const last = p.history[0];
      if (last === undefined) continue; // never registered: the register's own screen asks for it
      push({ id: `people:${p.userId}`, source: "PEOPLE", kind: "pharmacist_lapsed", params: { name: p.fullName, username: p.username, no: last.registrationNo },
        clock: { code: "lapsed", tone: "rd" }, ref, tier: 0, key: 1,
        facts: [{ k: "pharmacist", v: p.username, as: "text" }, { k: "council", v: last.council, as: "text" }, { k: "number", v: last.registrationNo, as: "text" },
          ...(last.validUntil === null ? [] : [{ k: "validUntil", v: last.validUntil, as: "date" as const }])] });
      continue;
    }
    const facts: NeedFact[] = [
      { k: "pharmacist", v: p.username, as: "text" }, { k: "council", v: c.council, as: "text" }, { k: "number", v: c.registrationNo, as: "text" },
      ...(c.validUntil === null ? [] : [{ k: "validUntil", v: c.validUntil, as: "date" as const }]),
    ];
    const left = c.validUntil === null ? null : days(today, c.validUntil);
    if (left !== null && left <= LAW_NOTICE_DAYS) {
      push({ id: `people:${p.userId}`, source: "PEOPLE", kind: "pharmacist_expiring", params: { name: p.fullName, username: p.username, no: c.registrationNo, days: left, until: c.validUntil! },
        clock: { code: "days_left", n: left, tone: left <= 7 ? "rd" : "gd" }, ref, facts, tier: 1, key: left });
    } else if (isTrialRegistration(c.registrationNo)) {
      push({ id: `people:${p.userId}`, source: "PEOPLE", kind: "pharmacist_trial", params: { name: p.fullName, username: p.username, no: c.registrationNo },
        clock: { code: "open", tone: "gd" }, ref, facts, tier: 7, key: 0 });
    }
  }

  // ── PAY ──
  const pay = input.pay;
  if (pay !== null) {
    const billFacts = (rows: OfficePay["overdue"]): NeedFact[] =>
      rows.slice(0, FACT_BILLS).map((b) => ({ k: `${b.billNo} · ${b.vendorName}`, raw: true as const, v: b.outstandingPaise, as: "money" as const }));
    const sum = (rows: OfficePay["overdue"]): number => rows.reduce((s, b) => s + b.outstandingPaise, 0);
    if (pay.overdue.length > 0) {
      const late = Math.max(...pay.overdue.map((b) => b.overdueDays));
      const msme = pay.overdue.filter((b) => b.msme).length;
      push({ id: "pay:overdue", source: "PAY", kind: "pay_overdue", params: { count: pay.overdue.length, msme, total: sum(pay.overdue), days: late },
        clock: { code: "days_late", n: late, tone: "rd" }, ref: { kind: "payRun", id: null }, tier: 2, key: -late,
        facts: [...billFacts(pay.overdue), { k: "total", v: sum(pay.overdue), as: "money" }] });
    }
    const due = (msme: boolean): OfficePay["dueThisWeek"] => pay.dueThisWeek.filter((b) => b.msme === msme);
    for (const msme of [true, false]) {
      const rows = due(msme);
      if (rows.length === 0) continue;
      const first = rows.map((b) => b.dueDate ?? today).sort()[0]!;
      const left = Math.max(0, days(today, first));
      const facts = [...billFacts(rows)];
      if (msme && pay.plan.creditPaise > 0) facts.push({ k: "lessCredit", v: -pay.plan.creditPaise, as: "money" });
      facts.push({ k: msme && pay.plan.creditPaise > 0 ? "payable" : "total", v: Math.max(0, sum(rows) - (msme ? pay.plan.creditPaise : 0)), as: "money" });
      push({ id: msme ? "pay:msme" : "pay:due", source: "PAY", kind: msme ? "pay_msme_due" : "pay_due", params: { count: rows.length, total: sum(rows), until: first, days: left,
        vendors: [...new Set(rows.map((b) => b.vendorName))].slice(0, 3).join(" · ") },
      clock: { code: "days_left", n: left, tone: msme ? "gd" : "no" }, ref: { kind: "payRun", id: null }, tier: msme ? 2 : 5, key: left, facts });
    }
    for (const r of pay.runs.filter((x) => x.status === "pending_authorisation")) {
      const waited = minutesSince(r.submittedAt ?? r.createdAt, now);
      push({ id: `pay:run:${r.id}`, source: "PAY", kind: "run_authorise", params: { runNo: r.runNo, total: r.totalPaise, vendors: r.vendorCount, bills: r.billCount },
        clock: { code: "waited", n: waited, tone: "no" }, ref: { kind: "run", id: r.id }, tier: 3, key: -waited,
        facts: [{ k: "run", v: r.runNo, as: "text" }, { k: "vendors", v: r.vendorCount, as: "count" }, { k: "bills", v: r.billCount, as: "count" }, { k: "total", v: r.totalPaise, as: "money" }] });
    }
    for (const b of pay.held) {
      const ago = daysSince(b.createdAt, now);
      push({ id: `pay:bill:${b.id}`, source: "PAY", kind: "bill_held", params: { billNo: b.billNo, vendor: b.vendorName, over: b.totalPaise - b.expectedTotalPaise },
        clock: { code: "days_ago", n: ago, tone: "no" }, ref: { kind: "bill", id: b.id }, tier: 4, key: -ago,
        facts: [{ k: "vendorBill", v: b.vendorBillNo, as: "text" }, { k: "bill", v: b.totalPaise, as: "money" }, { k: "grnValue", v: b.expectedTotalPaise, as: "money" },
          { k: "difference", v: b.totalPaise - b.expectedTotalPaise, as: "money" }] });
    }
  }

  // ── BUY ──
  const buy = input.buy;
  if (buy !== null) {
    for (const p of buy.awaitingYou) {
      const waited = minutesSince(p.submittedAt ?? p.createdAt, now);
      push({ id: `buy:po:${p.id}`, source: "BUY", kind: "po_approve", params: { poNo: p.poNo, vendor: p.vendorName, total: p.totalPaise, lines: p.lineCount, tier: p.approvalTier ?? "head" },
        clock: { code: "waited", n: waited, tone: "no" }, ref: { kind: "po", id: p.id }, tier: 3, key: -waited,
        facts: [{ k: "vendor", v: p.vendorName, as: "text" }, { k: "lines", v: p.lineCount, as: "count" }, { k: "value", v: p.totalPaise, as: "money" },
          ...(p.expectedDate === null ? [] : [{ k: "expected", v: p.expectedDate, as: "date" as const }])] });
    }
    for (const p of buy.overdue) {
      const late = p.expectedDate === null ? 0 : Math.max(0, days(p.expectedDate, today));
      push({ id: `buy:po:${p.id}`, source: "BUY", kind: "po_overdue", params: { poNo: p.poNo, vendor: p.vendorName, days: late, expected: p.expectedDate ?? "" },
        clock: { code: "days_late", n: late, tone: "gd" }, ref: { kind: "po", id: p.id }, tier: 4, key: -late,
        facts: [{ k: "vendor", v: p.vendorName, as: "text" }, { k: "value", v: p.totalPaise, as: "money" }, ...(p.expectedDate === null ? [] : [{ k: "expected", v: p.expectedDate, as: "date" as const }])] });
    }
    for (const p of buy.drafts) {
      push({ id: `buy:po:${p.id}`, source: "BUY", kind: "po_draft", params: { poNo: p.poNo, vendor: p.vendorName, total: p.totalPaise, lines: p.lineCount, agent: p.source === "agent" ? 1 : 0 },
        clock: { code: "draft", tone: "no" }, ref: { kind: "po", id: p.id }, tier: 9, key: 0,
        facts: [{ k: "vendor", v: p.vendorName, as: "text" }, { k: "lines", v: p.lineCount, as: "count" }, { k: "value", v: p.totalPaise, as: "money" }] });
    }
    const late = new Set(buy.overdue.map((p) => p.id));
    const receive = buy.toReceive.filter((p) => !late.has(p.id));
    if (receive.length > 0) {
      push({ id: "buy:receive", source: "BUY", kind: "po_receive", params: { count: receive.length, vendors: [...new Set(receive.map((p) => p.vendorName))].slice(0, 3).join(" · ") },
        clock: { code: "open", tone: "no" }, ref: { kind: "grnDesk", id: null }, tier: 9, key: 1,
        facts: receive.slice(0, FACT_BILLS).map((p) => ({ k: `${p.poNo} · ${p.vendorName}`, raw: true as const, v: p.totalPaise, as: "money" as const })) });
    }
    if (buy.shortages.length > 0) {
      push({ id: "buy:shortages", source: "BUY", kind: "shortages", params: { count: buy.shortages.length, drugs: buy.shortages.slice(0, 3).map((s) => s.drugName).join(" · ") },
        clock: { code: "open", tone: "no" }, ref: { kind: "purchasePlan", id: null }, tier: 9, key: 2,
        facts: buy.shortages.slice(0, FACT_BILLS).map((s) => ({ k: s.drugName, raw: true as const, v: s.qtyWanted ?? "—", as: "text" as const })) });
    }
  }

  // ── RETURN, and the expiry side of STOCK ──
  const ret = input.returns;
  if (ret !== null) {
    for (const r of ret.openRecalls) {
      const ago = daysSince(r.raisedAt, now);
      push({ id: `return:recall:${r.id}`, source: "RETURN", kind: "recall_open", params: { recallNo: r.recallNo, item: r.itemName, batch: r.batchNo, onHand: r.onHand },
        clock: { code: "days_ago", n: ago, tone: "rd" }, ref: { kind: "recall", id: r.id }, tier: 3, key: -ago,
        facts: [{ k: "item", v: r.itemName, as: "text" }, { k: "batch", v: r.batchNo, as: "text" }, { k: "onHand", v: r.onHand, as: "count" },
          ...(r.supplierName === null ? [] : [{ k: "supplier", v: r.supplierName, as: "text" as const }])] });
    }
    for (const r of ret.awaitingCredit) {
      const ago = daysSince(r.dispatchedAt, now);
      push({ id: `return:${r.id}`, source: "RETURN", kind: "credit_awaited", params: { vendor: r.vendorName, note: r.debitNoteNo ?? r.returnNo, total: r.totalPaise, days: ago },
        clock: { code: "days_ago", n: ago, tone: ago > 30 ? "gd" : "no" }, ref: { kind: "return", id: r.id }, tier: 5, key: -ago,
        facts: [{ k: "debitNote", v: r.totalPaise, as: "money" }, ...(r.dispatchedAt === null ? [] : [{ k: "dispatched", v: r.dispatchedAt.slice(0, 10), as: "date" as const }]),
          { k: "lines", v: r.lineCount, as: "count" }] });
    }
    // #1072 — a rate claim sent 30 days ago or more that the supplier has not credited: chase it, or drop it.
    for (const c of ret.claimsUnanswered ?? []) {
      const ago = daysSince(c.sentAt, now);
      push({ id: `return:claim:${c.id}`, source: "RETURN", kind: "rate_claim_unanswered", params: { vendor: c.vendorName, bill: c.billNo, total: c.totalPaise, days: ago },
        clock: { code: "days_ago", n: ago, tone: "gd" }, ref: { kind: "rateClaim", id: c.id }, tier: 5, key: -ago,
        facts: [{ k: "vendorBill", v: c.vendorBillNo, as: "text" }, { k: "claim", v: c.totalPaise, as: "money" },
          ...(c.sentAt === null ? [] : [{ k: "sent", v: c.sentAt.slice(0, 10), as: "date" as const }])] });
    }
    for (const w of ret.writeOffsToPost) {
      push({ id: `return:wo:${w.id}`, source: "RETURN", kind: "writeoff_post", params: { no: w.writeOffNo, store: w.storeName, value: w.totalValuePaise },
        clock: { code: "open", tone: "on" }, ref: { kind: "writeoff", id: w.id }, tier: 5, key: 0,
        facts: [{ k: "store", v: w.storeName, as: "text" }, { k: "lines", v: w.lineCount, as: "count" }, { k: "value", v: w.totalValuePaise, as: "money" }] });
    }
    for (const w of ret.writeOffsAwaiting) {
      const ago = daysSince(w.requestedAt, now);
      push({ id: `return:wo:${w.id}`, source: "RETURN", kind: "writeoff_approval", params: { no: w.writeOffNo, store: w.storeName, value: w.totalValuePaise },
        clock: { code: "days_ago", n: ago, tone: "no" }, ref: { kind: "writeoff", id: w.id }, tier: 6, key: 1,
        facts: [{ k: "store", v: w.storeName, as: "text" }, { k: "lines", v: w.lineCount, as: "count" }, { k: "value", v: w.totalValuePaise, as: "money" }] });
    }
    const e = ret.expiring;
    if (e.expired + e.d90 > 0) {
      push({ id: "stock:expiry", source: "STOCK", kind: e.expired > 0 ? "expiry_expired" : "expiry", params: {
        count: e.d90, value: e.d90ValuePaise, expired: e.expired, expiredValue: e.expiredValuePaise,
        returnable: ret.plan.lines, returnableValue: ret.plan.taxablePaise, vendors: ret.plan.vendors, destroy: ret.plan.toDestroy, destroyValue: ret.plan.toDestroyValuePaise,
      }, clock: e.expired > 0 ? { code: "lapsed", tone: "rd" } : { code: "window", n: 90, tone: "no" }, ref: { kind: "returnPlan", id: null }, tier: 6, key: 0,
      facts: [
        ...(e.expired > 0 ? [{ k: "expired", v: e.expiredValuePaise, as: "money" as const }] : []),
        { k: "within30", v: e.d30, as: "count" }, { k: "within90", v: e.d90ValuePaise, as: "money" },
        { k: "returnable", v: ret.plan.taxablePaise, as: "money" }, { k: "toDestroy", v: ret.plan.toDestroyValuePaise, as: "money" },
      ] });
    }
  }

  // ── STOCK: GRNs waiting for the pharmacist's QC; the opening-stock sheet's as one row per sheet ──
  const grns = input.grns;
  if (grns !== null) {
    const sheets = new Map<string, GrnAtQc[]>();
    for (const g of grns) {
      if (g.challanNo.startsWith("OPENING/")) { sheets.set(g.challanNo, [...(sheets.get(g.challanNo) ?? []), g]); continue; }
      const ago = daysSince(g.createdAt, now);
      push({ id: `stock:grn:${g.id}`, source: "STOCK", kind: "grn_qc", params: { grnNo: g.grnNo, challan: g.challanNo, vendor: g.vendorName, lines: g.lines },
        clock: ago === 0 ? { code: "today", tone: "on" } : { code: "days_ago", n: ago, tone: "gd" }, ref: { kind: "grn", id: g.id }, tier: 8, key: -ago,
        facts: [{ k: "vendor", v: g.vendorName, as: "text" }, { k: "challan", v: g.challanNo, as: "text" }, { k: "lines", v: g.lines, as: "count" }] });
    }
    for (const [challan, list] of sheets) {
      const oldest = list.map((g) => g.createdAt).sort()[0]!;
      const ago = daysSince(oldest, now);
      const lines = list.reduce((s, g) => s + g.lines, 0);
      push({ id: `stock:opening:${challan}`, source: "STOCK", kind: "opening_qc", params: { count: list.length, challan, lines },
        clock: ago === 0 ? { code: "today", tone: "on" } : { code: "days_ago", n: ago, tone: "gd" }, ref: { kind: "grn", id: list[0]!.id }, tier: 8, key: -ago,
        facts: [{ k: "grns", v: list.length, as: "count" }, { k: "lines", v: lines, as: "count" }, ...list.slice(0, FACT_BILLS).map((g) => ({ k: g.grnNo, raw: true as const, v: g.lines, as: "count" as const }))] });
    }
  }

  // ── STOCK: the emergency trays (stage D4) — a deficient tray not restocked red at tier 0; a daily or monthly check
  //    missed, and tray stock expiring inside 30 days, amber ──
  const trays = input.trays;
  if (trays !== null) {
    for (const d of trays.deficient) {
      const waited = minutesSince(d.checkedAt, now);
      push({ id: `stock:tray:${d.trayId}`, source: "STOCK", kind: "tray_deficient", params: { tray: d.name, location: d.location, no: d.no },
        clock: { code: "waited", n: waited, tone: "rd" }, ref: { kind: "tray", id: d.trayId }, tier: 0, key: -waited,
        facts: [{ k: "tray", v: d.name, as: "text" }, { k: "location", v: d.location, as: "text" }, { k: "trayCheckNo", v: d.no, as: "text" }] });
    }
    for (const m of trays.dailyMissed) {
      push({ id: `stock:tray-daily:${m.trayId}`, source: "STOCK", kind: "tray_daily_missed", params: { tray: m.name, location: m.location },
        clock: { code: "today", tone: "gd" }, ref: { kind: "tray", id: m.trayId }, tier: 4, key: 3,
        facts: [{ k: "tray", v: m.name, as: "text" }, { k: "location", v: m.location, as: "text" }] });
    }
    for (const m of trays.monthlyMissed) {
      push({ id: `stock:tray-monthly:${m.trayId}:${m.month}`, source: "STOCK", kind: "tray_monthly_missed", params: { tray: m.name, location: m.location, month: m.month },
        clock: { code: "open", tone: "gd" }, ref: { kind: "tray", id: m.trayId }, tier: 4, key: 4,
        facts: [{ k: "tray", v: m.name, as: "text" }, { k: "location", v: m.location, as: "text" }] });
    }
    for (const e of trays.expiring) {
      const left = days(today, e.expiryDate);
      push({ id: `stock:tray-expiry:${e.trayId}:${e.batchNo}:${e.itemName}`, source: "STOCK", kind: "tray_expiring",
        params: { tray: e.name, item: e.itemName, batch: e.batchNo, expiry: e.expiryDate, qty: e.qty },
        clock: { code: "days_left", n: Math.max(left, 0), tone: "gd" }, ref: { kind: "tray", id: e.trayId }, tier: 6, key: left,
        facts: [{ k: "tray", v: e.name, as: "text" }, { k: "item", v: e.itemName, as: "text" }, { k: "batch", v: e.batchNo, as: "text" }, { k: "expiry", v: e.expiryDate, as: "date" }, { k: "onHand", v: e.qty, as: "count" }] });
    }
  }

  // ── LAW: the antimicrobial steward (stage D5) — nobody appointed red at tier 0, an ask waiting past 4 h amber ──
  const steward = input.steward;
  if (steward !== null) {
    if (steward.notAppointed) {
      push({ id: "law:steward", source: "LAW", kind: "steward_not_appointed", params: {}, clock: { code: "missing", tone: "rd" }, ref: { kind: "steward", id: null }, tier: 0, key: 1 });
    }
    for (const w of steward.waiting) {
      const waited = minutesSince(w.requestedAt, now);
      push({ id: `law:steward:${w.approvalId}`, source: "LAW", kind: "steward_approval_waiting", params: { no: w.dispenseNo ?? "", hours: Math.floor(waited / 60) },
        clock: { code: "waited", n: waited, tone: "gd" }, ref: { kind: "steward", id: w.approvalId }, tier: 3, key: -waited,
        facts: [{ k: "dispenseNo", v: w.dispenseNo ?? "", as: "text" }] });
    }
  }

  // ── STOCK: the fridges (stage D3) — an open excursion red at tier 0, a reading missed today amber ──
  const cold = input.cold;
  if (cold !== null) {
    for (const e of cold.open) {
      const waited = minutesSince(e.openedAt, now);
      push({ id: `stock:cold:${e.id}`, source: "STOCK", kind: "cold_excursion_open", params: { no: e.no, label: e.label, store: e.storeCode, batches: e.batches },
        clock: { code: "waited", n: waited, tone: "rd" }, ref: { kind: "coldExcursion", id: e.id }, tier: 0, key: -waited,
        facts: [{ k: "excursionNo", v: e.no, as: "text" }, { k: "fridge", v: e.label, as: "text" }, { k: "store", v: e.storeCode, as: "text" }, { k: "heldBatches", v: e.batches, as: "count" }] });
    }
    for (const m of cold.missed) {
      push({ id: `stock:cold-missed:${m.unitId}:${m.slot}`, source: "STOCK", kind: "cold_reading_missed", params: { label: m.label, store: m.storeCode, slot: m.slot },
        clock: { code: "today", tone: "gd" }, ref: { kind: "coldUnit", id: m.unitId }, tier: 4, key: 2,
        facts: [{ k: "fridge", v: m.label, as: "text" }, { k: "store", v: m.storeCode, as: "text" }, { k: "slot", v: m.slot, as: "text" }] });
    }
  }

  // ── STOCK: new drug items waiting for approval past 24 h (#1069) — one row, the decision is this person's ──
  const waiting = input.newItems ?? [];
  if (waiting.length > 0) {
    const oldest = waiting[0]!;
    const waited = minutesSince(oldest.askedAt, now);
    push({ id: "stock:new-items", source: "STOCK", kind: "new_items_waiting",
      params: { count: waiting.length, items: waiting.slice(0, 3).map((w) => w.name).join(" · "), hours: Math.floor(waited / 60) },
      clock: { code: "waited", n: waited, tone: "gd" }, ref: { kind: "newItems", id: null }, tier: 3, key: -waited,
      facts: waiting.slice(0, FACT_BILLS).map((w) => ({ k: w.name, raw: true as const, v: w.code, as: "text" as const })) });
  }

  out.sort((a, b) => a.tier - b.tier || a.key - b.key || a.id.localeCompare(b.id));
  const sides = NEED_SOURCES.filter((s) => {
    switch (s) {
      case "BUY": return input.buy !== null;
      case "PAY": return input.pay !== null;
      case "RETURN": return input.returns !== null;
      case "STOCK": return input.returns !== null || input.grns !== null || input.cold !== null || input.trays !== null || (input.newItems ?? null) !== null;
      case "LAW": return input.retail !== null || input.cabinet !== null || input.adr !== null || input.incidents !== null || input.steward !== null;
      case "PEOPLE": return input.pharmacists !== null;
    }
    return false;
  });
  return {
    rows: out.map((r): NeedRow => ({ id: r.id, source: r.source, kind: r.kind, params: r.params, clock: r.clock, ref: r.ref, facts: r.facts, tier: r.tier })),
    sides,
    money: pay === null ? null : {
      dueThisWeekPaise: pay.dueThisWeek.reduce((s, b) => s + b.outstandingPaise, 0), overduePaise: pay.overduePaise,
      msmeDueThisWeek: pay.dueThisWeek.filter((b) => b.msme).length,
    },
    copilot: { po: buy?.plan ?? null, pay: pay?.plan ?? null, returns: ret?.plan ?? null },
  };
}

const isDenied = (e: unknown): boolean =>
  (e instanceof PharmacyError || e instanceof MaterialsError) && e.code === "permission_denied";

/** Read a side only with its route's grant; a refusal from inside the read drops the side, anything else throws. */
async function side<T>(db: Db, userId: string, grants: readonly string[], read: () => Promise<T>): Promise<T | null> {
  let held = false;
  for (const g of grants) if (await hasPermission(db, userId, g, "hospital")) { held = true; break; }
  if (!held) return null;
  try {
    return await read();
  } catch (e) {
    if (isDenied(e)) return null;
    throw e;
  }
}

async function grnsAtQc(db: Db): Promise<GrnAtQc[]> {
  const rows = await listGrns(db, { status: "gate_qc" });
  if (rows.length === 0) return [];
  const ids = rows.map((g) => g.id);
  const vendorIds = [...new Set(rows.map((g) => g.vendorId))];
  const [counts, names] = await Promise.all([
    db.select({ grnId: grnLines.grnId, n: count() }).from(grnLines).where(inArray(grnLines.grnId, ids)).groupBy(grnLines.grnId),
    db.select({ id: vendors.id, name: sql<string>`coalesce(${vendors.tradeName}, ${vendors.legalName})` }).from(vendors).where(inArray(vendors.id, vendorIds)),
  ]);
  const lines = new Map(counts.map((c) => [c.grnId, Number(c.n)]));
  const vendor = new Map(names.map((v) => [v.id, v.name]));
  return rows.map((g) => ({
    id: g.id, grnNo: g.grnNo, challanNo: g.challanNo, vendorName: vendor.get(g.vendorId) ?? "", lines: lines.get(g.id) ?? 0, createdAt: g.createdAt.toISOString(),
  }));
}

/** `GET /pharmacy/office/needs` — every side this person may read, federated and ranked. */
export async function officeNeeds(db: Db, actor: Actor, now: Date = new Date()): Promise<OfficeNeeds> {
  const empty: NeedInputs = {
    buy: null, pay: null, returns: null, grns: null, retail: null, cabinet: null, pharmacists: null, adr: null, incidents: null, cold: null, steward: null, trays: null,
    newItems: null,
  };
  if (actor.type !== "user") return buildNeeds(empty, now);
  const id = actor.id;
  const [buy, pay, returns, grns, retail, cabinet, pharmacists, adr, incidents, cold, steward, trays, newItems] = await Promise.all([
    side(db, id, ["materials.po.raise"], () => officeToday(db, actor, now)),
    side(db, id, ["materials.bills.manage"], () => officePay(db, actor, now)),
    side(db, id, ["materials.returns.manage"], () => officeReturns(db, actor, now)),
    side(db, id, ["materials.grn.qc"], () => grnsAtQc(db)),
    side(db, id, ["pharmacy.retail.manage"], () => retailLicenceState(db, now)),
    side(db, id, [CUSTODY_PERMISSION, LICENCES_PERMISSION, "pharmacy.register.read"], () => controlledToday(db, actor, now)),
    side(db, id, ["pharmacy.pharmacists.manage"], () => listPharmacists(db, now)),
    side(db, id, [ADR_MANAGE_PERMISSION], () => adrAwaitingPvpi(db, actor)),
    side(db, id, [INCIDENT_REVIEW_PERMISSION], () => incidentsAwaitingReview(db, actor)),
    side(db, id, [COLDCHAIN_RECORD_PERMISSION, COLDCHAIN_MANAGE_PERMISSION], () => coldChainToday(db, actor, now)),
    side(db, id, [LICENCES_PERMISSION], () => stewardToday(db, now)),
    side(db, id, [TRAYS_CHECK_PERMISSION, TRAYS_MANAGE_PERMISSION], () => traysToday(db, actor, now)),
    side(db, id, [ITEMS_APPROVE_PERMISSION], () => newItemsWaiting(db, now)),
  ]);
  return buildNeeds({ buy, pay, returns, grns, retail, cabinet, pharmacists, adr, incidents, cold, steward, trays, newItems }, now);
}
