import { ToCollect } from "../components/to-collect";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { PatientPicker } from "../components/patient-picker";
import { SubmitButton } from "../components/submit-button";
import type { PatientPickerHit } from "../components/patient-picker";
import { usePatientInHandOptional } from "../lib/patient-in-hand";
import { DeskModal } from "../components/desk-modal";
import { PapersSheet } from "./desk-one/papers";
import { ageOf, initialsOf, sexLetter, tokenLabel } from "./desk-one/model";
import { getPatientPhoto } from "../lib/patients-api";
import { api } from "../lib/api";
import { InvoicePrint } from "../components/invoice-print";
import { MoneyInput } from "../components/money-input";
import { TenderEditor } from "../components/tender-editor";
import { fmtPaise, useDebounced } from "../lib/format";
import {
  billingErrorCode, billingErrorMessage, fetchFeeQuote, fetchInvoicePrint, issueInvoice,
  listServices, previewInvoice,
} from "../lib/billing-api";
import type {
  WireDiscountCategory, WireInvoiceLineInput, WireIssueInvoiceBody, WireIssueInvoiceResult, WireTender,
} from "../lib/billing-api";
import { PaperScreen, ScreenTitle } from "../components/paper-screen";
import { usePaletteOptional } from "../components/command-palette";
import { useCopilot } from "../lib/use-copilot";
import { CopilotReport } from "../components/copilot-report";
import { AgentDock, logged } from "../components/agent-dock";
import type { AgentLine } from "../components/agent-dock";
import { listCoverages } from "../lib/patients-api";
import type { WireCoverage } from "../lib/patients-api";
import { fetchCurrentSession, fetchPatientBalance } from "../lib/billing-api";
import type { WireDueRow } from "../lib/billing-api";
import type { TenderMode } from "../lib/billing-api";
import { OwnerCreditAsk } from "./owner-credit-ask";
import { CreditChip } from "../components/patient-credit";

/**
 * THE BILLING COUNTER (Plan 08 §11 / D2 / D3 / D7 / D8) — the cashier's one screen: pick the
 * patient, pull the visit's fee quote, build the lines, watch the priced preview, take mixed
 * tenders, extend credit when the money is short, and print.
 *
 * Four standing rules shape this file:
 *  · MONEY IS INTEGER PAISE, END TO END. `MoneyInput` and `TenderEditor` yield integers and the
 *    request body carries integers; no float is constructed anywhere on the path (K38).
 *  · THE SERVER IS AUTHORITATIVE. No status code is branched on beyond `api()`'s 2xx split — the
 *    screen reads `code` out of the ratified `{ statusCode, message, code, detail? }` body. There is
 *    NO client permission model: a 403 renders inline where the cashier can read it.
 *  · THE FEE BRANCH IS NEVER RE-DERIVED HERE. `GET /billing/visits/:encounterId/fee-quote` is the
 *    single source (pipeline-B carried item 5: two server copies of that branch already disagree,
 *    and a third in the browser would be the worst of them).
 *  · THIS SCREEN OWNS THE 15 s POLLING CONVENTION'S TEETH (K39). Its ONE polling read is the dues
 *    sidebar — the only thing on the counter that changes underneath the cashier while she works.
 *    T14/T15/T16 assert the interval's PRESENCE; the assertion that it actually re-fetches lives
 *    here, on fake timers.
 */
const POLL_MS = 15_000;

/** The preview is priced by the server on every edit; debounce so a keystroke is not a request. */
const PREVIEW_DEBOUNCE_MS = 250;

/** The fee line's id, mirroring `charge-rules.ts`'s `FEE_LINE_ID` so quote and invoice agree. */
const FEE_LINE_ID = "fee";

/**
 * ═══ FD-25 BACKLOG 6 — THE THREE LANE KEYS, DRAWN AND BOUND FROM ONE ARRAY ═══
 *
 * The signed-off keymap gives this seat three bare digits —
 * `docs/design/2026-09-03-front-desk-three-seats/Keymap.dc.html`:
 *     { keys: ["1","2","3"], what: "Cash · UPI · Card", why: "bare digits, only when the cursor
 *       is not in a field" }
 * — and its `/billing` field order reads "Tender lane · or bare 1 / 2 / 3". The screen drew the
 * keycaps, `billingSeat.pay.laneHint` promised the keys in English AND Hindi, and nothing bound
 * them: `billing-counter.tsx` was the one screen missing from the census of window keydown
 * listeners. Desk One answers the same trio at its own bill stage, so a cashier moving between
 * `/counter` and `/billing` found the same key alive on one seat and dead on the other — which is
 * exactly the harm `desk-one.tsx` names: "a keycap that lies is worse than none".
 *
 * The order lives HERE rather than inline in the JSX so the digit a cashier READS on a lane button
 * and the digit the listener ANSWERS are one definition and cannot drift apart.
 */
const LANE_ORDER: readonly TenderMode[] = ["cash", "upi", "card"];

/**
 * A digit shortcut must never fire while the cashier is typing an amount, a reference, a PAN or a
 * credit reason into a field. Same predicate, same words, as `billing-office.tsx`'s tab keys —
 * except that SELECT is included, as `counter-figures.tsx`'s copy has it. That is not cosmetic
 * here: a lane seed REPLACES the whole tender row array, so a bare digit pressed while focus sits
 * on the tender mode select would silently destroy a mixed tender under construction (₹200 cash
 * and ₹360 UPI with its reference typed, collapsed into one ₹560 row). billing-office's digits
 * only switch a read-only tab, so its narrower copy is not a precedent for a money editor.
 */
function isTypingTarget(el: EventTarget | null): boolean {
  return el instanceof HTMLElement
    && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

const DISCOUNT_CATEGORIES: WireDiscountCategory[] = ["charity", "scheme", "negotiated_corporate", "employee"];

type LineDiscount = { category: WireDiscountCategory; valuePaise: number | undefined; reason: string };
type CounterLine = {
  lineId: string;
  serviceId: string;
  serviceName: string;
  qty: number;
  discount: LineDiscount | null;
};

/** A client-supplied draft id: the subject every pre-invoice approval binds to (D2 / `issueInvoice`). */
function newDraftId(): string {
  return `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * A line becomes a wire line input. A manual discount travels ONLY when it is complete — a
 * category with no value and no reason is a half-typed thought, and the server would refuse it.
 */
function toLineInput(line: CounterLine): WireInvoiceLineInput {
  const input: WireInvoiceLineInput = { lineId: line.lineId, serviceId: line.serviceId, qty: line.qty };
  const discount = line.discount;
  if (discount !== null && discount.valuePaise !== undefined && discount.reason.trim() !== "") {
    input.manualDiscount = {
      discountCategory: discount.category,
      kind: "flat_paise", // the counter's manual knock-off is a rupee amount; percent rules are the engine's
      value: discount.valuePaise,
      reason: discount.reason.trim(),
    };
  }
  return input;
}

function ErrorLine({ message, testId }: { message: string | null; testId: string }): React.ReactElement | null {
  if (message === null) return null;
  return <p role="alert" data-testid={testId} className="text-sm text-red-600">{message}</p>;
}

export function BillingCounter({ seated = false }: { seated?: boolean } = {}): React.ReactElement {
  const { t } = useTranslation();
  const search = useSearch({ strict: false }) as { encounterId?: string; coupon?: string };
  /*
    ═══ FD-26 — THE PATIENT WALKS HERE FROM THE BOOKING DESK ═══

    `/billing` is one of three front-desk chairs now (`screens/desk-one/seat-shell.tsx`), and a
    clerk who moves between them must not have to search for the person standing in front of them
    again — that is the "three route changes per patient" FD-2 measured and FD-9 deleted.
    `PatientPicker` has ALWAYS written the id into `PatientInHand` (`patient-picker.tsx:70-72`);
    nothing has ever read it back here, so the write was half a mechanism.

    OFF BY DEFAULT, and that default is what keeps this screen's 31 money tests valid unchanged:
    they mount `<BillingCounter />` with no provider and no carrier, and see exactly what they saw.
    Only the seat route passes `seated`.
  */
  const carrier = usePatientInHandOptional();
  /* While the palette is open the screen claims no key — `counter-figures.tsx`'s rule, and it is
     general rather than about Escape. Returns null outside a provider, as this suite mounts. */
  const palette = usePaletteOptional();

  const [patient, setPatient] = useState<PatientPickerHit | null>(null);
  const [encounterId, setEncounterId] = useState(search.encounterId ?? "");
  /*
    Once per mount. A ref rather than state because after the first attempt the cashier must be able
    to clear the patient and have them STAY cleared — a re-render that re-adopted would make the
    "issue another bill" reset (`:575`) impossible to complete.
  */
  const adopted = useRef(false);
  /** FD-27 — the reprint sheet, opened from the header. See `headerActions`. */
  const [papersOpen, setPapersOpen] = useState(false);
  const [lines, setLines] = useState<CounterLine[]>([]);
  const [serviceQuery, setServiceQuery] = useState("");
  const [tenders, setTenders] = useState<WireTender[]>([]);
  /*
   * Whether the tender editor holds anything the cashier entered — reported BY the editor, because
   * only it can see an incomplete row (a UPI amount with the reference still blank) that never
   * reaches `tenders`. It is what the bare lane digits refuse on; see the key handler below.
   */
  const [tenderDrafted, setTenderDrafted] = useState(false);
  const [discountApprovals, setDiscountApprovals] = useState<Record<string, string>>({});
  const [panNumber, setPanNumber] = useState("");
  const [form60, setForm60] = useState(false);
  const [panRequired, setPanRequired] = useState(false);
  const [creditReason, setCreditReason] = useState("");
  const [creditApprovalId, setCreditApprovalId] = useState("");
  /* GAP A3 — the owner's granted credit approval, handed over by `OwnerCreditAsk`. */
  const onCreditGranted = useCallback((id: string | null) => { setCreditApprovalId(id ?? ""); }, []);
  const [draftId, setDraftId] = useState(newDraftId);
  /*
   * ═══ FD-7 T6 — THE SCHEME RAIL FINALLY HAS A CASHIER ═══
   *
   * `couponCodes` and `attributionCode` have been on `WireIssueInvoiceBody` and on the preview
   * helper since RC-2, and on the server since T2 — and NOTHING ON THIS SCREEN COULD SET EITHER.
   * A coupon the patient handed over could not be typed in, and the partner slip they carried in
   * could not be recorded. The whole benefit engine underneath — memberships, coupon rules,
   * entitlement counters, redemptions and their reversal — has been reachable only by a caller
   * writing JSON by hand.
   *
   * They are held as ONE text field each and split on commit rather than as chips: a cashier types
   * what is printed on the paper, and a coupon that fails its rule must fail visibly (the server
   * names the rule) rather than be silently dropped by a parser on this side.
   */
  /*
    #658 — `/billing?coupon=A,B` is the card-recognition counter's hand-over: the codes it recognised
    arrive TYPED, never applied. They are only the field's starting text — the preview and the issue
    send them to the server, which checks every one exactly as it checks a typed code.
  */
  const [couponText, setCouponText] = useState(() =>
    (search.coupon ?? "").split(",").map((c) => c.trim()).filter((c) => c !== "").join(", "));
  const [attributionCode, setAttributionCode] = useState("");
  /**
   * FD-7 T9 — THE SLIP IS PRE-FILLED FROM WHAT THE DESK CAPTURED, and it has to be.
   *
   * The quote now falls back to `opd_encounters.attribution_code`, so without this the cashier would
   * see a price that a stored slip had already discounted, in a screen whose own slip field was
   * blank — and issuing from that blank field would send NO code and produce a different invoice.
   * That is exactly the quote/invoice disagreement RC-2's review named, arriving from the opposite
   * direction. Pre-filling makes the stored value visible, and makes any edit — including CLEARING
   * it — an explicit act that travels.
   *
   * Seeded ONCE PER ENCOUNTER, exactly like the fee line above: a cashier who cleared the field
   * cleared it on purpose, and a re-seed on every quote refetch would undo them mid-correction.
   *
   * HONESTLY LABELLED: the ENCOUNTER KEY is tested (switching patients re-seeds — a mutant that
   * drops it turns that row red). The "do not re-seed the SAME encounter" half is NOT, because this
   * suite cannot make the quote refetch: React Query hands back a stable `data` reference, so the
   * effect never re-runs and deleting the guard changes nothing observable here. It stays because
   * the defect it prevents is real — a refetch mid-correction silently restoring a slip the cashier
   * had just removed — and it is recorded as untested rather than counted as covered.
   */
  const [slipSeededFor, setSlipSeededFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [issued, setIssued] = useState<WireIssueInvoiceResult | null>(null);
  /* FD-25 — the artboard's three keyed lanes; a nonce so pressing the same lane twice re-seeds. */
  const [lane, setLane] = useState<{ mode: TenderMode; amountPaise: number; nonce: number } | null>(null);
  const [log, setLog] = useState<AgentLine[]>([]);
  // Line ids are per-counter and sequential: they are the key `discountApprovals` binds an approval
  // to, so they must be stable for the life of the draft and must not leak across bills.
  const lineSeq = useRef(0);
  const nextLineId = (): string => {
    lineSeq.current += 1;
    return `line-${String(lineSeq.current)}`;
  };

  // ——— reads ———————————————————————————————————————————————————————————————————————————————

  // Debounced: an encounter id typed by hand must not fire a quote per keystroke.
  /*
    FD-26 — adopt the carried patient, once, and only when the route asked for it. The read is the
    same `GET /patients/:id` the rest of the app uses; a refusal (a permission this cashier does not
    hold, or a row merged away) releases the carrier rather than retrying, so a dead id cannot sit in
    session storage being re-tried on every screen for the rest of the shift.
  */
  useEffect(() => {
    if (!seated || carrier === null || adopted.current) return;
    adopted.current = true;
    const held = carrier.inHand;
    if (held === null) return;
    void api<{ patient: { id: string; uhid: string; name: string | null; alias: string | null; administrativeGender: string; dob: string | null; phone?: string | null } }>(
      "GET", `/patients/${encodeURIComponent(held.patientId)}`,
    ).then(
      (detail) => {
        const p = detail.patient;
        setPatient((prev) => (prev !== null ? prev : {
          id: p.id, uhid: p.uhid, name: p.name ?? p.alias ?? p.uhid,
          administrativeGender: p.administrativeGender, dob: p.dob, phone: p.phone ?? null,
        }));
        if (held.encounterId !== null) setEncounterId((prev) => (prev === "" ? held.encounterId! : prev));
      },
      () => { carrier.release(); },
    );
  }, [seated, carrier]);

  const debouncedEncounterId = useDebounced(encounterId.trim(), PREVIEW_DEBOUNCE_MS);
  const feeQuote = useQuery({
    queryKey: ["billing", "fee-quote", debouncedEncounterId],
    queryFn: () => fetchFeeQuote(debouncedEncounterId),
    enabled: debouncedEncounterId !== "",
  });

  /*
    ═══ WHO THIS COUNTER IS ABOUT — ONE DEFINITION, AND EVERY CONSUMER READS IT ═══

    FD-28 derived this HERE, beside the quote it reads from, rather than from `shown` below: `shown`
    is declared after the quote's other consumers and a hook cannot be moved after them without
    changing hook order. FD-28 named it for the one box that first needed it — the dues rail — and
    that name is exactly why the defect below survived FD-28.

    Owner, 2026-09-12: *"I entered Encounter number V2609120001, it shows Patient name and service
    detail along with how much I need to collect … clicking 'Take 500' … error 'Pick a patient
    before issuing a bill'."*

    FD-28 taught the RAIL — the heading, the account box — to read whichever road the cashier
    arrived by, and left `submit` and the coverage read still keyed on `patient`, the person a
    cashier SEARCHED for. On `/billing?encounterId=…`, which is how the OPD desk hands a patient
    over and how the owner walked in, nobody is searched for. So the counter named the person,
    priced their visit, lit a button with their money on it, and then refused to issue on the
    ground that nobody had been picked.

    A name that says "dues" invites the next consumer to derive its own copy from `patient`, which
    is what both of those did. This one names the FACT — the person the bill is for, by whichever
    road the cashier arrived — so there is nothing left for a consumer to re-derive.
  */
  const resolvedPatientId = patient?.id ?? feeQuote.data?.patient?.id ?? null;

  /** THE screen's one polling read (K39). Dues move while the cashier is on another patient. */
  /*
    FD-28 — keyed on the RESOLVED person, not the picked one. Entered by `?encounterId=` nobody is
    picked, so this read never fired and the rail said "pick a patient before issuing a bill" beside
    a bill it was already pricing. `shownId` is declared above the quote's own consumers for that
    reason; see `shown`.
  */
  const dues = useQuery({
    queryKey: ["billing", "balance", resolvedPatientId ?? ""],
    queryFn: () => fetchPatientBalance(resolvedPatientId!),
    enabled: resolvedPatientId !== null,
    refetchInterval: POLL_MS,
  });

  const debouncedServiceQuery = useDebounced(serviceQuery, PREVIEW_DEBOUNCE_MS);
  const services = useQuery({
    queryKey: ["billing", "services"],
    queryFn: listServices,
    enabled: debouncedServiceQuery.trim().length >= 2,
  });

  const lineInputs = lines.map(toLineInput);
  /** Comma- or space-separated, trimmed, blanks dropped, order preserved — what the paper says. */
  const couponCodes = couponText.split(/[,\s]+/).map((c) => c.trim()).filter((c) => c !== "");
  const referral = attributionCode.trim();
  /**
   * The preview is priced by the SERVER on the debounced draft, and the request is built from the
   * debounced key itself — not from `lines` — so the body can never be one keystroke ahead of the
   * key it is cached under (an `enabled` that flipped on the live lines would fire the first
   * request with the previous, empty draft).
   */
  /*
   * FD-7 T6 — THE CODES ARE PART OF THE KEY, and that is the whole guard against the defect RC-2's
   * own review named: "a seat that quoted ₹450 through `fetchFeeQuote(id, codes)` would still have
   * issued at ₹500". The preview and the invoice must be asked in the SAME terms or the money
   * disagrees, so the coupon text and the slip travel inside the debounced key rather than beside it.
   */
  /*
   * ONE EXPRESSION, DEBOUNCED — not two that happen to agree. `liveKey` is every term the price
   * depends on as it stands right now; `previewKey` is that same string 250 ms later, and the gap
   * between them is what `previewIsCurrent` below reads. A hand-built second copy could drift by a
   * field and the comparison would quietly be false forever, so there is only one serialisation.
   */
  const liveKey = JSON.stringify({ encounterId: encounterId.trim(), lines: lineInputs, couponCodes, referral });
  const previewKey = useDebounced(liveKey, PREVIEW_DEBOUNCE_MS);
  const previewBody = JSON.parse(previewKey) as {
    encounterId: string; lines: WireInvoiceLineInput[]; couponCodes: string[]; referral: string;
  };
  const preview = useQuery({
    queryKey: ["billing", "preview", previewKey],
    queryFn: () =>
      previewInvoice({
        ...(previewBody.encounterId === "" ? {} : { encounterId: previewBody.encounterId }),
        lines: previewBody.lines,
        ...(previewBody.couponCodes.length > 0 ? { couponCodes: previewBody.couponCodes } : {}),
        ...(previewBody.referral === "" ? {} : { attributionCode: previewBody.referral }),
      }),
    enabled: previewBody.lines.length > 0,
  });

  /*
    ═══ ONE DEFINITION OF "THIS SCREEN HAS A PRICE": THE SERVER'S, SUCCEEDED, AND STILL THIS DRAFT ═══

    The `?? 0` that used to sit on the payable was the first half of this; the close review found the
    other two halves, both of which put a LIVE primary button under the red "do not tell the patient
    anything is due" alert:

     · A FAILED REFETCH. TanStack Query keeps `data` for a key when a background fetch of that key
       fails — query-core's reducer says so in as many words, "flag existing data as invalidated if
       we get a background error" — so `isError === true` and `data !== undefined` coexist. With
       `refetchOnWindowFocus` at its default, a cashier alt-tabbing away and back over a pricing
       outage lands there in one event. The screen read `preview.isError` and `preview.data` as two
       independent facts, so it printed ₹560.00 in 22px bold, the red alert under it, and an enabled
       button reading "Price unavailable — retry before issuing".

     · A PRICE FOR A DRAFT THAT HAS MOVED ON. `previewKey` is debounced by 250 ms and the request
       body is built from the LIVE inputs, so inside that window the figures on screen describe the
       PREVIOUS draft while the write would post the current one. A coupon typed and issued inside
       it posts codes the screen never priced: the server re-prices, and the difference between what
       the cashier took and what the bill came to is banked as an advance nobody warned her about.

    So there is one question — is `preview.data` a price for the draft in front of the cashier? —
    asked once, here. Every figure below reads `priced`, and the ignorance travels with it as
    `null`: `preview` itself is read only for the FAILURE, which is a different sentence to say.
  */
  const previewIsCurrent = previewKey === liveKey;
  const priced = preview.isError || !previewIsCurrent ? null : preview.data ?? null;

  /**
   * FD-25 — THE COVERAGE READ, and it is what closes a write-only table.
   *
   * `patient_coverages` has been collected at registration since FD-12 and read back by nothing.
   * This is the Corporate/TPA card's whole content — `payerName` and `employeeId`, exactly the
   * artboard's "East Central Railway · employee 41129" — and until now the build spec's conclusion
   * that the data did not exist was the reasonable reading, because nothing could reach it.
   */
  /*
    Keyed on the RESOLVED person (see `resolvedPatientId`). Keyed on the PICKED one this read never
    fired on the `?encounterId=` road, so a panel patient the OPD desk handed over got no
    Corporate/TPA card at all — the one surface that reads `patient_coverages` went blank on the
    road the desk actually uses, and read as "this patient has no panel".
  */
  const coverages = useQuery({
    queryKey: ["patient-coverages", resolvedPatientId ?? ""],
    queryFn: () => listCoverages(resolvedPatientId!),
    enabled: resolvedPatientId !== null,
    staleTime: 60_000,
  });

  /* The header's drawer pill. `billing.session.own`, which the cashier holds. */
  const session = useQuery({
    queryKey: ["cash-session"],
    queryFn: fetchCurrentSession,
    staleTime: 30_000,
    retry: false,
  });

  const print = useQuery({
    queryKey: ["billing", "print", issued?.invoiceId ?? ""],
    queryFn: () => fetchInvoicePrint(issued?.invoiceId ?? ""),
    enabled: issued !== null,
  });

  // The fee line is SEEDED from the quote, once, and stays editable afterwards — a cashier who
  // removed it has removed it on purpose (a revisit carries no fee line at all, D8).
  const quote = feeQuote.data;

  /*
    ═══ FD-28 — WHO THE RAIL IS ABOUT, and the picked patient is only one of the two roads to it ═══

    `/billing?encounterId=…` is the OPD desk's hand-off and the way this counter is normally reached.
    On that road nobody is PICKED, so every box keyed on `patient` rendered "pick a patient first"
    beside a bill it was already pricing. The quote now names the person (see the route's comment),
    so the rail reads whichever road the cashier arrived by.

    The picked patient WINS: a cashier who deliberately searched for somebody is making a statement,
    and a stale `?encounterId=` in the URL must not overrule it.
  */
  /*
    `administrativeGender` and `dob` are typed as present on both sources and are OPTIONAL here on
    purpose: a `PatientPickerHit` is built from a search row, and a row that reaches this screen
    without a sex crashed the whole counter on `sexLetter(undefined)` — measured, in this file's own
    suite. A cashier losing the entire billing screen because a record has no sex recorded is a far
    worse failure than the identity line being one letter short, so the absence is rendered, not
    thrown on.
  */
  const shown: {
    id: string; uhid: string; name: string | null;
    administrativeGender?: string | null; dob?: string | null; phone?: string | null;
  } | null = patient === null
    ? quote?.patient ?? null
    /*
      DESK-FIXES D (walk 12d) — "no number on file" for a patient with a mobile. A picked patient is a
      search row, and the picker used to drop the row's phone; it carries it now, and when the quote
      names the SAME person its phone fills a gap the pick left (a QR pick carries none).
    */
    : { ...patient, phone: patient.phone ?? (quote?.patient?.id === patient.id ? quote.patient.phone : undefined) };

  /*
    ═══════════════════════════════════════════════════════════════════════════════════════════════
    FD-36 — WHEN THE TWO ROADS NAME TWO PEOPLE, THE SCREEN REFUSES TO DRAW ONE
    ═══════════════════════════════════════════════════════════════════════════════════════════════

    Owner, 2026-09-13: *"I have a patient in hand, let's call him Ankit … in the Encounter Id field,
    I input encounter Id of another patient, lets call him Abhay … It shows Abhay's encounter/visit
    details under the Ankit."*

    `shown` above and `resolvedPatientId` are FD-28's answer to the opposite case — entered by
    `?encounterId=` with nobody picked, where the rail used to say "pick a patient before issuing a
    bill" beside a bill it was already pricing. That fallback is right and stays. What it never
    considered is DISAGREEMENT: with somebody picked AND a different encounter typed, `patient` wins
    the rail, the heading, the face and the dues poll while `quote` fills the visit card and the fee
    — one screen, two people, no warning.

    FLIPPING THE PRECEDENCE WOULD BE THE SAME BUG FACING THE OTHER WAY: it silently retargets the
    bill to whoever the encounter belongs to, while the cashier is looking at the person they
    searched for. So this is a STATE, not a winner — the screen names both and the cashier says
    which. It mirrors the server, which refuses the same pair with `patient_encounter_mismatch`
    (FD-35) rather than rebinding the bill for anybody.

    MERGE-SAFE BY CONSTRUCTION, and worth saying because the server half needed explicit care here:
    both ids are already canonical. A `PatientPickerHit` comes from `searchPatients`, which returns
    active rows only, and `quote.patient` comes from `getPatientSummaries`, which resolves the merge
    chain before it answers. Two spellings of one merged person therefore arrive as one id and this
    never fires on them.
  */
  const conflict = patient !== null && quote?.patient != null && patient.id !== quote.patient.id
    ? { picked: patient, visitOf: quote.patient }
    : null;

  /*
    THE FACE, read back rather than assumed. `hasPhoto` on a search hit is a snapshot from the moment
    the row was searched; a photo taken at registration two minutes ago would be missed. A 404 is the
    ordinary answer for a patient with no photo and is swallowed, exactly as Desk One swallows it.
  */
  const [photo, setPhoto] = useState<string | null>(null);
  /* The same id as `resolvedPatientId` by construction (`shown` is `patient ?? quote.patient`), and
     read from it rather than derived again — a second derivation is a second thing to forget. */
  const shownId = resolvedPatientId;
  useEffect(() => {
    setPhoto(null);
    if (shownId === null) return;
    let live = true;
    void getPatientPhoto(shownId).then(
      (p) => { if (live && p !== null) setPhoto(`data:${p.mimeType};base64,${p.imageBase64}`); },
      () => { /* no photo on file is the common case, not an error worth showing a cashier */ },
    );
    return () => { live = false; };
  }, [shownId]);

  useEffect(() => {
    if (quote === undefined) return;
    if (slipSeededFor === quote.encounterId) return;
    setSlipSeededFor(quote.encounterId);
    setAttributionCode(quote.attributionCode ?? "");
  }, [quote, slipSeededFor]);
  /*
    ═══ A FEE ALREADY ON A LIVE BILL IS NOT SEEDED INTO THE NEXT DRAFT ═══

    Owner, 2026-09-12: the rail said UNPAID on a visit already charged, and pressing Take returned
    *"invoice INV/26-27/000020 already charges this service on this visit"*.

    The stamp was the lie the owner saw; THIS is what walked them into the refusal. The counter
    pre-fills the visit's consult fee from the quote — correct on a visit that has not been billed,
    and on one that has it builds a draft whose only line is guaranteed to be refused, prices it at
    ₹500, and puts that figure on the button. The cashier can take the cash before the server ever
    sees the draft.

    So the seed asks what the server already told us: a fee on a LIVE invoice (not entered-in-error,
    not fully credited — `liveInvoiceCharging`'s own definition) is not seeded again. The cashier can
    still add the consult by hand, deliberately, and then gets the refusal with its sentence; what
    they no longer get is a duplicate they never asked for.
  */
  useEffect(() => {
    if (quote === undefined || quote.free) return;
    if (quote.alreadyBilled != null) return;
    const feeServiceId = quote.feeServiceId;
    if (feeServiceId === null) return;
    const priced = quote.draft?.lines[0];
    setLines((current) => {
      if (current.some((line) => line.lineId === FEE_LINE_ID)) return current;
      return [
        { lineId: FEE_LINE_ID, serviceId: feeServiceId, serviceName: priced?.serviceName ?? feeServiceId, qty: 1, discount: null },
        ...current,
      ];
    });
  }, [quote]);

  // ——— derived money ————————————————————————————————————————————————————————————————————————

  /*
    ═══ THE PAYABLE IS A SERVER FACT OR IT IS UNKNOWN — IT IS NEVER AN INVENTED ZERO ═══

    This used to read `preview.data?.totals?.netPayablePaise ?? 0`, and that `?? 0` fused THREE
    states into one number: never asked for, in flight, and FAILED. A 503 from the pricing route
    therefore did not look like a failure anywhere on this screen — the totals block vanished, the
    three tender lanes went dark with no stated reason, the credit-remainder box and its mandatory
    reason input disappeared (disarming the pre-flight guard in `submit` with them), and the button
    changed from "Take ₹560.00" to "Issue — nothing to collect" and stayed ENABLED. Nothing said a
    request had failed. A cashier reads that as the verdict and tells the patient there is nothing
    to pay.

    So the type carries the ignorance: `null` means "this screen does not know", and every consumer
    below has to say what it does about that rather than inherit a zero. That is one definition
    instead of a guard at each of the six sites that read it.
  */
  const totals = priced?.totals ?? null;
  const payablePaise: number | null = totals === null ? null : totals.netPayablePaise;
  /** The preview asked and was refused — distinct from "not asked yet", which is also `null` above. */
  const previewFailed = preview.isError;
  const tenderedPaise = tenders.reduce((sum, tender) => sum + tender.amountPaise, 0);
  /* Unknown payable ⇒ no remainder to extend credit against; `submit` refuses the write outright. */
  const remainderPaise = payablePaise === null ? 0 : Math.max(payablePaise - tenderedPaise, 0);
  /*
    ═══ IS THERE ANYTHING TO COLLECT? ONE DEFINITION, TWO SOURCES, BOTH THE SERVER'S ═══

    The panel card and the visit stamp both make a claim about MONEY, and both used to make it from
    `intendedPayer` — a column on the encounter that says who the hospital MEANS to bill and nothing
    whatever about money arriving (`charge-rules.ts`: "Read from the ENCOUNTER, not from
    `draft.intendedPayer`"). A panel bill is priced at FULL GROSS — `benefits-payer.test.ts`: "full
    gross — the panel rate is the price" — so the green line said "nothing to collect at this
    counter" over a bill whose own submit button read "Take ₹560.00".

    The money facts this screen actually has are the priced preview and, on a visit with no lines to
    price, the quote's own `free` flag. A FREE revisit seeds no fee line, so the preview never runs
    and `totals` stays null forever: a gate written on the priced figure alone would print nothing
    at all about collection on the one visit where the sentence is unarguably true.
  */
  /*
    ═══ WHAT THE LEDGER SAYS ABOUT THIS VISIT'S FEE ═══

    Held apart from `collectablePaise` deliberately. They answer two questions that a cashier reads
    as one and that diverge exactly when it matters: "what would this draft cost" (below) and "has
    this visit's fee been paid" (here). The stamp asks the second and used to be told the first.
  */
  const visitMoneyStamp = quote?.visit?.feeStatus ?? null;
  const collectablePaise: number | null = payablePaise !== null
    ? payablePaise
    : quote?.free === true && lines.length === 0 ? 0 : null;
  const approvalLines = (priced?.lines ?? []).filter((line) =>
    line.candidates.some((candidate) => candidate.requiresApproval),
  );

  // ——— the three lanes, by button and by key ————————————————————————————————————————————————

  const takeLane = useCallback((mode: TenderMode): void => {
    // A lane arms the SERVER's payable. With no server figure there is nothing to arm, and the
    // three buttons are dark for exactly that reason.
    if (payablePaise === null) return;
    setLane({ mode, amountPaise: payablePaise, nonce: Date.now() });
    setLog((prev) => logged(prev, t("billingSeat.log.lane", { mode: t(`billing.tender.modes.${mode}`), amount: fmtPaise(payablePaise) })));
  }, [payablePaise, t]);

  /**
   * ═══ 1 / 2 / 3 — THE KEYCAPS THE SCREEN ALREADY DRAWS, NOW BOUND ═══
   *
   * Screen-local, exactly as `/billing/office` binds 1–4 to its tabs; `lib/keyboard.tsx` owns the
   * global keys and claims no digit. BOUND rather than deleted because the artboard assigns these
   * three and the seat promises them in prose in two languages — and deleting them would have
   * meant editing both locale files to unsay it.
   *
   * NEVER STRONGER THAN ITS BUTTON, AND DELIBERATELY WEAKER IN TWO PLACES. `payablePaise === null
   * || payablePaise === 0` is verbatim the `disabled` on `lane-*` below, so a key can never do what
   * its button refuses — the exact gap Desk One's own close review found on this very trio. On top
   * of that the key refuses two things a CLICK is still allowed to do, because a click is aimed at
   * a control and a bare digit is not:
   *
   *  · IT WILL NOT DESTROY A TENDER UNDER CONSTRUCTION. A lane seed REPLACES the whole row array.
   *    `isTypingTarget` covers a cursor in a field, and Chromium focuses a `<button>` when it is
   *    clicked — so the instant after "Add tender", the very button a mixed tender must be built
   *    with, focus sat on an element the predicate does not cover and every bare digit was live:
   *    ₹200 cash and ₹360 UPI with its reference typed, collapsed into one ₹560 row by a keystroke
   *    the hint above the lanes had just invited. `tenderDrafted` is the editor's own answer to
   *    "is there anything in me the cashier put there", so a row a LANE seeded is still replaceable
   *    (press 1, then 2 to correct it) and a row the cashier typed is not.
   *
   *  · IT IS DEAD ONCE THE INVOICE IS WRITTEN. This effect is declared above the `issued !== null`
   *    early return and hooks do not care about early returns, so the listener was mounted on the
   *    printed-receipt screen too — while the comment here claimed the return was the reason no
   *    guard was needed. A stray digit while the slip printed re-armed a lane against a bill that
   *    was already written and dropped a line into the log dated after it, which then rode into the
   *    next patient's dock (the log is not cleared by "Next bill"). The invariant is now asserted in
   *    the handler rather than assumed from the render.
   *
   * Ctrl/Alt/Meta + a digit is left to the browser (`Ctrl+1` switches tabs); `browserSafeKey` in
   * `lib/keyboard.tsx` is where that rule is written down.
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (issued !== null) return;
      if (e.altKey || e.ctrlKey || e.metaKey || isTypingTarget(e.target) || palette?.isOpen === true) return;
      // "1".."3" → the three lanes. Anything else (a letter, "", "Enter") indexes to undefined.
      const mode = LANE_ORDER[Number(e.key) - 1];
      if (mode === undefined) return;
      if (payablePaise === null || payablePaise === 0) return;
      if (tenderDrafted) return;
      e.preventDefault();
      takeLane(mode);
    };
    // The guard sits INSIDE the handler rather than short-circuiting the effect body, so the effect
    // always returns its cleanup and the listener is never left attached across a re-render.
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [issued, palette?.isOpen, payablePaise, takeLane, tenderDrafted]);

  // ——— the write ————————————————————————————————————————————————————————————————————————————

  const submit = async (idemKey: string): Promise<void> => {
    /*
      The RESOLVED person, not the picked one — the owner's 2026-09-12 refusal, and the reason
      `resolvedPatientId` is named for the fact instead of for the dues box. The server requires
      `patientId` on the body, so "resolved" has to hold all the way to the wire and not merely as
      far as the rail's heading. It stays a refusal rather than becoming an assertion: reached with
      no encounter typed and nobody searched for, there is genuinely no one to bill.
    */
    if (resolvedPatientId === null) {
      setError(t("billing.counter.pickPatientFirst"));
      setErrorCode(null);
      return;
    }
    /*
      FD-36 — the two roads name two people, so there is no bill to issue. The SERVER refuses this
      pair too (`patient_encounter_mismatch`, FD-35) and that is the load-bearing half; this one
      exists so the cashier is told at the counter rather than after the money is counted, and so
      the screen never sends a request it knows is contradictory.
    */
    if (conflict !== null) {
      setError(t("billing.counter.conflictRefused"));
      setErrorCode(null);
      return;
    }
    if (lines.length === 0) {
      setError(t("billing.counter.noLines"));
      setErrorCode(null);
      return;
    }
    /*
      THE COUNTER CANNOT ISSUE AGAINST A PRICE IT HAS NOT GOT — including a price that belongs to a
      draft the cashier has since edited, which is now the same `null` (see `priced`).

      HONESTLY LABELLED: this is UNREACHABLE through the button, and it is kept anyway. `disabled`
      at the submit button is computed from the same render's `payablePaise`, so no click can arrive
      here with it null; the refusal below is defence in depth against a future caller, not the
      load-bearing half. (The credit-reason refusal further down is the opposite by design: its
      button is deliberately left enabled so the refusal can SAY something.)
    */
    if (payablePaise === null) {
      setError(t(previewFailed ? "billingSeat.bill.previewFailed" : "billingSeat.bill.previewPending"));
      setErrorCode(billingErrorCode(preview.error));
      return;
    }
    // D2 step 3 / owner ruling 2, mirrored at the counter: unsettled without a REASON is refused
    // before anything leaves the browser, so "no request was sent" has exactly one cause (K45's
    // shape). The button is deliberately not disabled.
    if (remainderPaise > 0 && creditReason.trim() === "") {
      setError(t("billing.counter.creditReasonRequired"));
      setErrorCode(null);
      return;
    }
    setError(null);
    setErrorCode(null);

    const body: WireIssueInvoiceBody = {
      draftId,
      patientId: resolvedPatientId,
      lines: lineInputs,
    };
    if (encounterId.trim() !== "") body.encounterId = encounterId.trim();
    if (tenders.length > 0) {
      const receipt: NonNullable<WireIssueInvoiceBody["receipt"]> = { tenders };
      if (panNumber.trim() !== "") receipt.panNumber = panNumber.trim();
      if (form60) receipt.form60 = true;
      body.receipt = receipt;
    }
    if (remainderPaise > 0) {
      const credit: NonNullable<WireIssueInvoiceBody["credit"]> = { reason: creditReason.trim() };
      if (creditApprovalId.trim() !== "") credit.approvalId = creditApprovalId.trim();
      body.credit = credit;
    }
    const approvals = Object.fromEntries(
      Object.entries(discountApprovals).filter(([, id]) => id.trim() !== "").map(([lineId, id]) => [lineId, id.trim()]),
    );
    if (Object.keys(approvals).length > 0) body.discountApprovals = approvals;
    // The SAME terms the preview above was priced with — see the preview key's comment.
    if (couponCodes.length > 0) body.couponCodes = couponCodes;
    if (referral !== "") body.attributionCode = referral;

    try {
      setIssued(await issueInvoice(body, idemKey));
    } catch (e) {
      const code = billingErrorCode(e);
      setErrorCode(code);
      setError(billingErrorMessage(e));
      // The two refusals that ASK FOR SOMETHING rather than just refusing: reveal the control the
      // cashier now needs. Everything else is read and acted on outside this screen.
      if (code === "pan_required") setPanRequired(true);
    }
  };

  // ——— the printed invoice REPLACES the counter (exactly one `.print-doc` is ever mounted) ———

  // ——— the printed invoice REPLACES the counter (exactly one `.print-doc` is ever mounted) ———

  /*
    ═══ FD-COPILOT — DECLARED ABOVE THE EARLY RETURN, WHICH IS WHY IT READS A MIRROR ═══

    `useCopilot` is a hook and the receipt branch below returns before the counter's own state is
    computed, so calling it where that state lives would make it a CONDITIONAL hook — React's rule,
    and the linter caught it. `admin-users.tsx:230` already solved this exact shape: a `useRef`
    mirror, written each render where the values exist, read by the fallback.

    The benefit and the panel are facts about the QUOTE ON THIS SCREEN, which no server was asked
    about, so they stay as they were and answer when the copilot does not recognise the question.
    One collision worth naming: `"why"` is captured by the benefit branch, so "why is this panel…"
    answers about discounts. The server sees the question first now, which NARROWS that rather than
    curing it; curing it belongs with the other chains.
  */
  const agentState = useRef<{
    benefitPaise: number;
    panel: WireCoverage | null;
    duesCount: number;
    shown: { name: string | null; uhid: string; phone?: string | null } | null;
  }>({ benefitPaise: 0, panel: null, duesCount: 0, shown: null });

  const copilot = useCopilot({
    /*
      The person this counter is actually about — `shown` is the RESOLVED one, which FD-36 made the
      single source after two roads could name two people. Their name goes to the masker by value,
      so a cashier who types it never sends it anywhere.
    */
    terms: () => {
      const { shown: who } = agentState.current;
      return [who?.name, who?.uhid, who?.phone].filter((x): x is string => typeof x === "string" && x !== "");
    },
    fallback: (question: string): string | null => {
      const q = question.trim().toLowerCase();
      if (q === "") return null;
      const st = agentState.current;
      if (q.includes("benefit") || q.includes("discount") || q.includes("why")) {
        return st.benefitPaise === 0
          ? t("billingSeat.agent.noBenefit")
          : t("billingSeat.agent.benefit", { amount: fmtPaise(st.benefitPaise) });
      }
      if (q.includes("panel") || q.includes("corporate") || q.includes("tpa")) {
        return st.panel === null
          ? t("billingSeat.agent.noPanel")
          : t("billingSeat.agent.panel", { payer: st.panel.payerName ?? "—", id: st.panel.employeeId ?? st.panel.beneficiaryId ?? "—" });
      }
      if (q.includes("owe") || q.includes("due") || q.includes("outstanding")) {
        return t("billingSeat.agent.dues", { count: st.duesCount });
      }
      return null;
    },
  });

  if (issued !== null) {
    /*
      Still populated: `setIssued` does not clear the field, and the reset below only runs when the
      cashier asks for the NEXT bill. So the visit this invoice belongs to is still named here.
    */
    const issuedEncounterId = encounterId.trim();
    return (
      <PaperScreen testId="billing-issued">
        <div style={{ flexGrow: 1, padding: "20px 24px", display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="no-print" style={{ display: "flex", flexDirection: "column", gap: 9 }}>
            <ScreenTitle title={t("billing.counter.title")} route="/billing" />
            <p data-testid="issued-invoice-no" className="mo" style={{ fontSize: 15, fontWeight: 600 }}>
              {t("billing.counter.issued", { invoiceNo: issued.invoiceNo })}
            </p>
            {/*
              THE SURPLUS IS NOT AN ERROR, and it never was. `unallocatedPaise` is money the patient
              handed over beyond this bill; it sits on their account as an advance. Green, stated,
              and in the same words the cash-lane banner promised before the money was taken.
            */}
            {issued.unallocatedPaise > 0 && (
              <p data-testid="unallocated-banner" className="pill on" style={{ height: "auto", padding: "8px 11px" }}>
                {t("billing.counter.unallocated", { amount: fmtPaise(issued.unallocatedPaise) })}
              </p>
            )}
            {issued.warnings.map((warning) => (
              <p key={warning} data-testid={`warning-${warning}`} className="pill gd" style={{ height: "auto", padding: "8px 11px" }}>
                {t(`billing.warning.${warning}`)}
              </p>
            ))}
          </div>
          {print.data !== undefined && <InvoicePrint data={print.data} />}
          {/*
            ═══ FD-28 — THE BILL IS NOT THE ONLY PAPER THE PATIENT LEAVES WITH ═══

            Owner, 2026-09-06: *"when the billing is done a invoice appears on the screen with 'print
            invoice' text below. But what about OPD prescription print?"*

            Right, and the gap was structural rather than a missing button: this screen knew about
            exactly one document — the invoice it had just rendered from its own state. The
            prescription sheet, the token slip and the payment receipt are all queued against the
            same ENCOUNTER by the server, and nothing here had ever looked at them.

            The papers sheet is where they live (FD-27), so this opens that rather than growing a
            second list beside it. Shown only when the bill belongs to a visit: a counter sale has no
            encounter and therefore no slips.
          */}
          {issuedEncounterId !== "" && (
            <button
              className="sec no-print"
              type="button"
              data-testid="issued-papers"
              style={{ alignSelf: "flex-start" }}
              onClick={() => { setPapersOpen(true); }}
            >
              {t("billingSeat.rail.papersForVisit")}
            </button>
          )}
          <DeskModal
            open={papersOpen}
            onClose={() => { setPapersOpen(false); }}
            title={t("billingSeat.rail.papersForVisit")}
            titleId="issued-papers-title"
            testId="issued-papers-sheet"
            width={620}
          >
            {papersOpen && issuedEncounterId !== "" ? (
              <PapersSheet encounterId={issuedEncounterId} when={null} />
            ) : null}
          </DeskModal>
          <button
            className="sec no-print"
            type="button"
            style={{ alignSelf: "flex-start" }}
            onClick={() => {
              setIssued(null);
              setDraftId(newDraftId()); // a new bill is a new approval subject (D2)
              lineSeq.current = 0;
              setLines([]);
              setTenders([]);
              setPatient(null);
              setEncounterId("");
              setCreditReason("");
              setCreditApprovalId("");
              setPanNumber("");
              setForm60(false);
              setPanRequired(false);
              setDiscountApprovals({});
              setLane(null);
            }}
          >
            {t("billing.counter.nextBill")}
          </button>
        </div>
      </PaperScreen>
    );
  }

  const serviceMatches = (services.data?.items ?? []).filter((service) => {
    const needle = debouncedServiceQuery.trim().toLowerCase();
    return needle !== "" && (service.name.toLowerCase().includes(needle) || service.code.toLowerCase().includes(needle));
  });

  const pricedLines = priced?.lines ?? [];
  /*
    ═══ THE CONTEST'S LOSERS, AND THE ONE THING THEY ARE NOT ═══

    A candidate with `rejected !== null` is NOT a losing contestant — it is an adjustment that could
    not apply at all (`over_cap`, `unknown_category`). Drawing it struck-through beside the winner
    would tell a cashier "your camp slip lost to the membership" when the truth is "your camp slip
    was never eligible", and those are different sentences to say to a patient. Only genuine
    contestants are shown as losers.
  */
  const contested = pricedLines.filter((line) => line.winner !== null
    && line.candidates.some((c) => c !== line.winner && c.rejected === null));
  const benefitPaise = (priced?.totals?.discountPaise ?? 0);

  /* The panel arrangement, if registration recorded one. See `listCoverages` for why it is new. */
  const panel: WireCoverage | null = (coverages.data?.items ?? [])
    .find((c) => c.kind === "corporate" || c.kind === "tpa" || c.kind === "cghs" || c.kind === "esic") ?? null;
  const panelPays = quote?.intendedPayer !== undefined && quote.intendedPayer !== "self";

  /*
    ═══ FD-COPILOT — THIS COUNTER'S OWN STATE, NOW THE FALLBACK ═══

    The benefit and the panel are facts about the QUOTE ON THIS SCREEN, which no server was asked
    about, so they stay exactly as they were and run when the copilot does not recognise the
    question. One consequence worth naming: `"why"` used to be captured by the benefit branch, so
    "why is this panel…" answered about discounts. The server now sees the question first, and the
    branch only gets what the catalog could not route — which narrows that collision rather than
    curing it. Curing it belongs with the other nine chains.
  */
  /*
    The mirror is filled HERE, where the values exist, and read by the fallback declared above the
    early return. `admin-users.tsx` does exactly this for the same reason.
  */
  agentState.current = { benefitPaise, panel, duesCount: (dues.data?.dues ?? []).length, shown };

  const headerActions = (
    <>
      {/*
        ═══ FD-27 — THE CASHIER'S OWN DOOR TO THE PAPER ═══

        Owner, 2026-09-06: *"A user with Billing permission don't have any way to print the OPD
        prescription (A4 size) … if the patient comes back saying he lost the bill … can he print it
        again?"* This seat mounts no Desk One, so the papers sheet the history rows open is not
        reachable here — and this is the seat the owner named. It is the SAME component, opened on
        the encounter this counter is already billing against.

        Disabled with no encounter rather than hidden: a cashier looking for the reprint button
        needs to find it and be told what it wants, not fail to find it and conclude it was never
        built. That is the report this whole phase came from.
      */}
      <button
        type="button"
        className="sec"
        data-testid="counter-papers"
        disabled={encounterId.trim() === ""}
        title={encounterId.trim() === "" ? "Name the visit first — papers belong to a visit" : "slips and bills for this visit, and a way to print them again"}
        onClick={() => { setPapersOpen(true); }}
      >
        Their papers
      </button>
      <span className={session.data?.session == null ? "pill" : "pill on"} data-testid="drawer-pill">
        {session.data?.session == null
          ? t("billingSeat.header.noDrawer")
          : t("billingSeat.header.drawerOpen", { float: fmtPaise(session.data.session.openingFloatPaise) })}
      </span>
      {/*
        A PLAIN ANCHOR, NOT `<Link>`, and the reason is a test constraint recorded by FD-7: this
        screen's suite renders it outside a `RouterProvider`, so a router-aware component here
        throws. `/api/*` path separation is what makes the plain href land on the SPA, not the API.
      */}
      <a className="sec" style={{ textDecoration: "none" }} href="/counter/instruments">
        {t("nav.counterInstruments")}
      </a>
    </>
  );

  return (
    <PaperScreen testId="billing-seat">
      <div style={{ flexGrow: 1, display: "flex", flexDirection: "column", padding: "18px 22px", gap: 14, minWidth: 0 }}>
        {/*
          ═══ FD-26 — ONE HEADER, AND INSIDE A SEAT IT IS THE SEAT'S ═══

          `ScreenTitle` exists because a `.pp` screen sits under the app header and needs to say
          which screen it is. Inside a `SeatShell` there IS no app header — the frame's own 46px row
          already reads `DESK ONE / Registration · Appointment · Billing · <clerk>` with Billing lit
          — so drawing "Billing counter /billing" beneath it is a second title for one screen, which
          is the two-headers defect FD-25 recorded and worked around by renaming a button.

          The ACTIONS are not chrome and do not go: the drawer pill is a live money precondition and
          the card-recognition door is reachable from nowhere else. They keep their row.
        */}
        {seated ? (
          <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 9 }}>
            {headerActions}
          </div>
        ) : (
          <ScreenTitle title={t("billing.counter.title")} route="/billing" actions={headerActions} />
        )}

        <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
          {/* ═══ LEFT RAIL — who is paying, and what they already owe ═══ */}
          <div style={{ width: 290, flexShrink: 0, display: "flex", flexDirection: "column", gap: 13 }}>
            <div className="box" style={{ padding: 14 }}>
              <span className="tag">{t("billingSeat.rail.paying")}</span>
              {conflict !== null ? (
                /*
                  FD-36 — the blend, refused where it used to be drawn. Both people by name and
                  UHID, and the two ways out: keep the person at the window and drop the visit, or
                  bill the visit and drop the person. No third reading is offered, and nothing below
                  this renders while it stands.
                */
                <div data-testid="patient-conflict" style={{ marginTop: 9, display: "flex", flexDirection: "column", gap: 9 }}>
                  <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: "var(--red, #b42318)" }}>
                    {t("billingSeat.rail.conflict.title")}
                  </p>
                  <p style={{ margin: 0, fontSize: 12, color: "var(--dim)" }}>{t("billingSeat.rail.conflict.explain")}</p>
                  <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                    <div>
                      <span className="tag">{t("billingSeat.rail.conflict.inHand")}</span>
                      <div data-testid="conflict-picked" style={{ fontSize: 13.5, fontWeight: 600 }}>
                        {conflict.picked.name ?? "—"}{" "}
                        <span className="mo" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--dim)" }}>{conflict.picked.uhid}</span>
                      </div>
                    </div>
                    <div>
                      <span className="tag">{t("billingSeat.rail.conflict.thisVisit")}</span>
                      <div data-testid="conflict-visit" style={{ fontSize: 13.5, fontWeight: 600 }}>
                        {conflict.visitOf.name ?? "—"}{" "}
                        <span className="mo" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--dim)" }}>{conflict.visitOf.uhid}</span>
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
                    <button
                      className="sec"
                      data-testid="conflict-keep-picked"
                      onClick={() => { setEncounterId(""); }}
                    >
                      {t("billingSeat.rail.conflict.keepPicked", { name: conflict.picked.name ?? conflict.picked.uhid })}
                    </button>
                    <button
                      className="sec"
                      data-testid="conflict-use-visit"
                      onClick={() => { setPatient(null); }}
                    >
                      {t("billingSeat.rail.conflict.useVisit", { name: conflict.visitOf.name ?? conflict.visitOf.uhid })}
                    </button>
                  </div>
                </div>
              ) : shown === null ? (
                <div style={{ marginTop: 9 }}>
                  <p style={{ margin: "0 0 9px", color: "var(--faint)", fontSize: 12.5 }}>
                    {t("billing.counter.pickPatientFirst")}
                  </p>
                  <PatientPicker autoFocus onPick={setPatient} />
                </div>
              ) : (
                /*
                  ═══ FD-28 — THE PERSON, AS THE REST OF THE APPLICATION DRAWS THEM ═══

                  Owner, 2026-09-06: *"left panel is failing to show patient picture thumbnail,
                  neither the age, gender and phone number. Copy that feature from other pages."*

                  It showed a name and a UHID. Age and sex were on `PatientPickerHit` all along and
                  simply were not rendered; the phone and the face were never fetched. The shape is
                  the dossier's — a 44px square, then name, then the mono identity line — because a
                  cashier and a registration clerk looking at the same person across two screens
                  should not have to re-learn where to look.
                */
                <div data-testid="paying-name" style={{ marginTop: 9, display: "flex", gap: 11, alignItems: "flex-start" }}>
                  <div style={{
                    width: 44, height: 44, borderRadius: 6, background: "var(--wash)", flexShrink: 0,
                    display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden",
                    border: "1px solid var(--line)",
                  }}>
                    {photo === null ? (
                      <span style={{ fontSize: 13, fontWeight: 600, color: "var(--dim)" }}>{initialsOf(shown.name ?? "")}</span>
                    ) : (
                      <img data-testid="paying-photo" src={photo} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                    )}
                  </div>
                  <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                    <span style={{ fontSize: 15.5, fontWeight: 600, lineHeight: "19px" }}>{shown.name ?? "—"}</span>
                    <span className="mo" style={{ fontSize: 11.5, color: "var(--dim)" }} data-testid="paying-identity">
                      {ageOf(shown.dob ?? null) === "" ? "" : `${ageOf(shown.dob ?? null)} `}
                      {shown.administrativeGender == null ? "" : sexLetter(shown.administrativeGender)}
                      {" · "}{shown.uhid}
                    </span>
                    <span><CreditChip patientId={resolvedPatientId} testId="billing-credit" /></span>
                    <span className="mo" style={{ fontSize: 11.5, color: shown.phone == null ? "var(--faint)" : "var(--dim)" }} data-testid="paying-phone">
                      {shown.phone ?? t("billingSeat.rail.noPhone")}
                    </span>
                  </div>
                </div>
              )}
              {/*
                ═══ THE VISIT CARD IS NOT NESTED UNDER THE PATIENT, AND THE SUITE CAUGHT THAT ═══

                The artboard draws them together because its fixture has both. This screen is
                ENTERED as `/billing?encounterId=…` from the OPD desk — that hand-off is the route's
                whole `validateSearch` — so a quote routinely exists before a patient is picked, and
                nesting the fee branch inside `patient !== null` hid it on exactly the road the
                screen is reached by. Found by `fee-branch` going missing, not by looking.
              */}
              {/* FD-36 — `conflict` suppresses it: this card IS the half that was being read under
                  the wrong person's name, and drawing it beside a refusal would keep the blend. */}
              {quote === undefined || conflict !== null ? null : (
                <>
                    <div style={{ marginTop: 12, padding: "11px 12px", background: "var(--wash)", borderRadius: 6 }}>
                      <span className="tag">{t("billingSeat.rail.thisVisit")}</span>
                      <div style={{ display: "flex", alignItems: "center", gap: 9, marginTop: 7, flexWrap: "wrap" }}>
                        {/*
                          DESK-FIXES B (walk 53) — a visit a doctor's referral opened is stored as
                          `revisit` (that is how the fee rule frees it) and read "Revisit" here. The
                          quote's `freeReason` says WHY it is free, so the label says referral.
                        */}
                        <span className="pill" data-testid="fee-branch">
                          {quote.freeReason?.kind === "referral_window"
                            ? t("billing.visitType.referral")
                            : quote.freeReason?.kind === "camp_pass"
                            ? t("billing.visitType.campPass")
                            : t(`billing.visitType.${quote.visitType}`)}
                        </span>
                        {quote.free ? (
                          <span data-testid="fee-free" className="pill on">
                            {quote.freeReason?.kind === "referral_window"
                              ? t("billing.counter.freeReferral", { until: quote.freeReason.windowEndsOn })
                              : quote.freeReason?.kind === "camp_pass"
                              ? t("billing.counter.freeCampPass", { until: quote.freeReason.windowEndsOn })
                              : t("billing.counter.freeVisit")}
                          </span>
                        ) : (
                          <span data-testid="fee-amount" className="mo" style={{ fontSize: 13, fontWeight: 600 }}>
                            {fmtPaise(quote.draft?.totals.netPayablePaise ?? 0)}
                          </span>
                        )}
                      </div>
                      {/*
                        THE STAMP IS OUTLINED, NEVER FILLED — desk-one.css §3. A filled stamp reads
                        as a button; this is a state, and a patient sees it upside down across a
                        counter.

                        TWO AXES, TWO MARKS, AND THEY USED TO BE ONE. "PANEL when somebody else is
                        paying, UNPAID until the money lands" — the comment that stood here — names
                        two different facts, and the single stamp made the first ERASE the second.
                        A panel bill therefore never read UNPAID however much was outstanding, on a
                        bill the server prices at full gross. Worse, `stamp pd` is literally the
                        PAID class (`desk-one/overlays.tsx`'s own legend), so the counter was the
                        one site in the repo painting PAID on an unpaid bill; the other four gate it
                        on a money fact. `intendedPayer` says WHO is billed and never whether money
                        arrived, so it now rides BESIDE the money stamp instead of replacing it.

                        Nothing is ever collected on a DRAFT, so the money mark is UNPAID whenever
                        something is owed — and ₹0, the same mark Desk One draws for a free visit,
                        when the server's own figure says nothing is.
                      */}
                      {/*
                        ═══ FD-28 — THE TOKEN NUMBER, WHICH THE STAMP HAS ALWAYS IMPLIED AND NEVER SAID ═══

                        Owner, 2026-09-06: *"there's no way a billing user would know, against which
                        token number the billing needs to be done as the user can't see it first
                        hand in the panel."*

                        A `token-stamp` reading UNPAID has been in this rail since FD-25 — with no
                        token beside it. The patient is holding a slip that says PED-1 and the
                        cashier had nothing on screen to match it against, so the only way to be sure
                        they were billing the right visit was to read out an encounter id.

                        `tokenLabel` is Desk One's, so the counter and the slip spell it the same
                        way — the owner's ruling that a token reads by DEPARTMENT ("MED-4"), not by
                        doctor. A deferred visit genuinely has no token yet and says so rather than
                        printing a dash a cashier would read as a data error.
                      */}
                      <div style={{ marginTop: 9, display: "flex", gap: 7, alignItems: "center", flexWrap: "wrap" }}>
                        {quote.visit == null ? null : quote.visit.tokenNo === null ? (
                          <span data-testid="visit-token-none" style={{ fontSize: 11, color: "var(--faint)" }}>
                            {t("billingSeat.rail.noToken")}
                          </span>
                        ) : (
                          <span className="mo" data-testid="visit-token" style={{ fontSize: 17, fontWeight: 700, letterSpacing: ".02em" }}>
                            {tokenLabel(quote.visit.departmentCode, quote.visit.tokenNo)}
                          </span>
                        )}
                        {/*
                          ═══ THE MONEY STAMP IS THE LEDGER'S VERDICT, NOT THE DRAFT'S ARITHMETIC ═══

                          Owner, 2026-09-12: *"that is showing that this specific visit/encounter id
                          is unpaid … if the visit was already charged then why does the screen show
                          UNPAID on the left panel?"*

                          It read `collectablePaise` — the priced DRAFT in front of the cashier. A
                          draft is never paid, so this branch could only ever say UNPAID, and it said
                          it over a visit whose consult fee sat on a fully settled invoice. It was
                          not reading the wrong number; it was answering a different question from
                          the one the stamp appears to answer, which is worse, because the number was
                          right and the sentence was false.

                          `quote.visit.feeStatus` is the server's projection of the invoice ledger
                          for THIS visit's fee — the same derivation the OPD queue has stamped tokens
                          with since RC-1, so the two surfaces cannot disagree about one visit.

                          The draft figure remains the fallback and only where the server states no
                          verdict (billing unconfigured): a free visit still stamps ₹0 from the quote.
                        */}
                        {visitMoneyStamp === "settled" ? (
                          <span className="stamp pd" data-testid="token-stamp">{t("billingSeat.rail.paidStamp")}</span>
                        ) : visitMoneyStamp === "credit" ? (
                          <span className="stamp un" data-testid="token-stamp">{t("billingSeat.rail.creditStamp")}</span>
                        ) : visitMoneyStamp === "free" ? (
                          <span className="stamp pd" data-testid="token-stamp">{fmtPaise(0)}</span>
                        ) : visitMoneyStamp === "unsettled" ? (
                          <span className="stamp un" data-testid="token-stamp">{t("billingSeat.rail.unpaidStamp")}</span>
                        ) : collectablePaise === 0 ? (
                          <span className="stamp pd" data-testid="token-stamp">{fmtPaise(0)}</span>
                        ) : (
                          <span className="stamp un" data-testid="token-stamp">{t("billingSeat.rail.unpaidStamp")}</span>
                        )}
                        {panelPays && (
                          <span className="stamp pd" data-testid="payer-stamp">{t("billingSeat.rail.panelStamp")}</span>
                        )}
                      </div>
                      {/*
                        The bill that already charges this visit's fee, NAMED — because "PAID" alone
                        does not tell a cashier which paper the patient is holding, and because the
                        refusal that used to be the only way to learn this arrived after the money
                        was counted. The invoice number is the one the server would have quoted.
                      */}
                      {quote.alreadyBilled != null && (
                        <p data-testid="already-billed" style={{ margin: "7px 0 0", fontSize: 11.5, color: "var(--faint)" }}>
                          {t("billingSeat.rail.alreadyBilled", { invoiceNo: quote.alreadyBilled.invoiceNo })}
                        </p>
                      )}
                      {quote.visit == null ? null : (
                        <div className="mo" data-testid="visit-no" style={{ marginTop: 5, fontSize: 10.5, color: "var(--faint)" }}>
                          {quote.visit.visitNo} · {quote.visit.serviceDate}
                        </div>
                      )}
                    </div>
                </>
              )}
            </div>

            {/*
              FD-36 — "ON THEIR ACCOUNT" HAS NO ANTECEDENT WHILE TWO PEOPLE ARE ON THE SCREEN.

              Found by screenshotting the refusal rather than by the test: the panel above had
              stopped naming anybody, and a money figure was still sitting under the word "their".
              It is the picked patient's balance, which is the SAME half-rendering the visit card
              was — one person's fact drawn where the screen has refused to say who it is about.
            */}
            {conflict !== null ? null : (
            <div className="box" style={{ padding: 14 }}>
              <span className="tag">{t("billingSeat.rail.onTheirAccount")}</span>
              <div data-testid="dues-sidebar" style={{ marginTop: 9, display: "flex", flexDirection: "column", gap: 5 }}>
                {resolvedPatientId === null && (
                  <p style={{ margin: 0, fontSize: 12, color: "var(--faint)" }}>{t("billing.counter.pickPatientFirst")}</p>
                )}
                {/*
                  ═══ FD-28 — THE TOTAL, WHICH THIS BOX FETCHED AND NEVER ADDED UP ═══

                  Owner, 2026-09-06: *"'On their Account' section in the left panel, looks like it is
                  not fetching all the related information."*

                  It was fetching every row and rendering each one's outstanding — and never the sum,
                  which is the only figure a cashier says out loud before quoting today's. The
                  dossier has led with the total since FD-14; this rail listed the parts and left the
                  arithmetic to the person at the counter.

                  Summed from the server's own per-row figures and nothing else. Each row is already
                  floored at zero server-side, so one over-collected bill cannot mask another's dues.
                */}
                {resolvedPatientId !== null && (dues.data?.dues ?? []).length > 0 && (
                  <>
                    {/*
                      THE SERVER'S TOTAL, not a client sum over the rows. `patientBalance` floors
                      each bill at zero before adding, so one over-collected invoice cannot mask
                      another's dues — arithmetic this screen has no business repeating, and the
                      thesis it prints two boxes below: "every figure is the server's".
                    */}
                    <span className="mo" data-testid="dues-total" style={{ fontSize: 19, fontWeight: 600 }}>
                      {fmtPaise(dues.data?.outstandingPaise ?? 0)}
                    </span>
                    <span style={{ fontSize: 11.5, color: "var(--dim)" }}>
                      {t("billingSeat.rail.totalOutstanding", { count: (dues.data?.dues ?? []).length })}
                    </span>
                  </>
                )}
                {/*
                  ═══ THE ADVANCE, WHICH THIS RAIL HAS NEVER SHOWN AND IS THE HALF THAT CHANGES WHAT
                      THE CASHIER SAYS ═══

                  Dues and advances are ONE mechanism (owner ruling 2026-08-18) — the same receipt
                  row pays a bill or banks a deposit. Reading only the dues half is what made this
                  box look like it was "not fetching all the related information": a patient with
                  ₹2,000 on deposit was asked for the full amount at the window.
                */}
                {(dues.data?.advancePaise ?? 0) > 0 && (
                  <div data-testid="advance-held" style={{ marginTop: 7, paddingTop: 7, borderTop: "1px solid var(--line2)" }}>
                    <span className="mo" style={{ fontSize: 14, fontWeight: 600, color: "var(--green)" }}>
                      {fmtPaise(dues.data?.advancePaise ?? 0)}
                    </span>
                    <span style={{ fontSize: 11.5, color: "var(--dim)" }}> {t("billingSeat.rail.advanceHeld")}</span>
                  </div>
                )}
                {resolvedPatientId !== null && (dues.data?.dues ?? []).length === 0 && (
                  <>
                    <span className="mo" style={{ fontSize: 19, fontWeight: 600 }}>{fmtPaise(0)}</span>
                    <span style={{ fontSize: 11.5, color: "var(--dim)" }}>{t("billing.counter.noDues")}</span>
                    <p style={{ margin: "5px 0 0", fontSize: 11, color: "var(--faint)", lineHeight: "15px" }}>
                      {t("billingSeat.rail.nothingCarried")}
                    </p>
                  </>
                )}
                {(dues.data?.dues ?? []).map((due: WireDueRow) => (
                  <div key={due.invoiceId} data-testid={`dues-row-${due.invoiceId}`} style={{ display: "flex", alignItems: "baseline", gap: 8, fontSize: 12 }}>
                    <span className="mo" style={{ color: "var(--dim)" }}>{due.invoiceNo}</span>
                    <span style={{ color: "var(--faint)", fontSize: 11 }}>{due.serviceDay}</span>
                    {due.creditExtended && (
                      /* The wire has carried this since Plan 08 and the rail never showed it. A bill
                         standing on CREDIT is a different conversation from one simply unpaid. */
                      <span className="pill gd" style={{ height: 18 }} data-testid={`dues-credit-${due.invoiceId}`}>credit</span>
                    )}
                    <span className="mo" style={{ marginLeft: "auto", fontWeight: 600 }}>{fmtPaise(due.outstandingPaise)}</span>
                  </div>
                ))}
              </div>
            </div>
            )}

            {/* OWNER 2026-10-09 — "To collect": the same block Desk One draws; Collect puts the visit on this counter. */}
            <ToCollect onCollect={(row) => { setEncounterId(row.encounterId); }} />

            <div className="box" style={{ padding: 14 }}>
              <label className="tag" htmlFor="counter-encounter" style={{ display: "block", marginBottom: 5 }}>
                {t("billing.counter.encounter")}
              </label>
              <input
                id="counter-encounter"
                className="in mo"
                value={encounterId}
                onChange={(e) => setEncounterId(e.target.value)}
              />
            </div>
          </div>

          {/* ═══ CENTRE — the bill, the contest, and the money ═══ */}
          <div style={{ flexGrow: 1, minWidth: 380, display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="box" style={{ padding: "15px 16px" }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
                <span style={{ fontSize: 15, fontWeight: 600 }}>{t("billingSeat.bill.heading")}</span>
                {/* The screen's whole thesis, said out loud where a cashier reads it. */}
                <span style={{ fontSize: 11.5, color: "var(--faint)" }}>{t("billingSeat.bill.subtitle")}</span>
              </div>

              <div style={{ display: "flex", gap: 11, padding: "7px 0", marginTop: 11, borderBottom: "1px solid var(--line)" }}>
                <span className="tag" style={{ flexGrow: 1 }}>{t("billingSeat.bill.service")}</span>
                <span className="tag" style={{ width: 38, textAlign: "right" }}>{t("billing.counter.qty")}</span>
                <span className="tag" style={{ width: 88, textAlign: "right" }}>{t("billingSeat.bill.gross")}</span>
                <span className="tag" style={{ width: 88, textAlign: "right" }}>{t("billingSeat.bill.benefit")}</span>
                <span className="tag" style={{ width: 88, textAlign: "right" }}>{t("billingSeat.bill.net")}</span>
              </div>

              {lines.length === 0 ? (
                <p style={{ margin: "11px 0 0", fontSize: 12, color: "var(--faint)" }}>{t("billing.counter.noLines")}</p>
              ) : lines.map((line) => {
                const priced = pricedLines.find((x) => x.lineId === line.lineId);
                return (
                  <div key={line.lineId} data-testid={`line-row-${line.lineId}`} style={{ borderTop: "1px solid var(--line2)", padding: "9px 0" }}>
                    <div style={{ display: "flex", gap: 11, alignItems: "center" }}>
                      <span style={{ flexGrow: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
                        <span style={{ fontSize: 13 }}>{line.serviceName}</span>
                        {priced?.gst === undefined ? null : (
                          <span className="mo" style={{ fontSize: 10, color: "var(--faint)" }}>
                            {t("billingSeat.bill.sac", { code: priced.gst.sacCode })}
                            {priced.gst.exempt ? ` · ${t("billingSeat.bill.exempt")}` : ""}
                          </span>
                        )}
                      </span>
                      <label className="sr-only" htmlFor={`line-qty-${line.lineId}`}>{t("billing.counter.qty")}</label>
                      <input
                        id={`line-qty-${line.lineId}`}
                        className="in mo"
                        type="number"
                        min={1}
                        value={line.qty}
                        onChange={(e) =>
                          setLines((current) =>
                            current.map((l) => (l.lineId === line.lineId ? { ...l, qty: Number(e.target.value) } : l)),
                          )
                        }
                        style={{ width: 38, height: 28, padding: "0 5px", textAlign: "right" }}
                      />
                      <span className="mo" style={{ width: 88, textAlign: "right", fontSize: 12.5 }}>
                        {priced === undefined ? "—" : fmtPaise(priced.grossPaise)}
                      </span>
                      {/* Benefit is GREEN when it exists and a faint dash when it does not — never 0.00. */}
                      <span
                        className="mo"
                        style={{
                          width: 88, textAlign: "right", fontSize: 12.5,
                          color: (priced?.discountPaise ?? 0) > 0 ? "var(--green)" : "var(--faint)",
                        }}
                      >
                        {priced === undefined || priced.discountPaise === 0 ? "—" : `−${fmtPaise(priced.discountPaise)}`}
                      </span>
                      <span className="mo" data-testid={`line-net-${line.lineId}`} style={{ width: 88, textAlign: "right", fontSize: 12.5, fontWeight: 600 }}>
                        {priced === undefined ? "—" : fmtPaise(priced.netPaise)}
                      </span>
                    </div>

                    <div style={{ display: "flex", gap: 7, marginTop: 7, alignItems: "center", flexWrap: "wrap" }}>
                      <span data-testid={`line-contest-${line.lineId}`} style={{ fontSize: 11, color: "var(--dim)", flexGrow: 1 }}>
                        {priced === undefined || priced.winner === null
                          ? t("billing.counter.noAdjustment")
                          : `${priced.winner.reason} · ${fmtPaise(priced.winner.amountPaise)}`}
                      </span>
                      <button
                        className="sec" type="button" data-testid={`line-discount-${line.lineId}`} style={{ height: 26 }}
                        onClick={() =>
                          setLines((current) =>
                            current.map((l) =>
                              l.lineId === line.lineId
                                ? { ...l, discount: l.discount === null ? { category: "charity", valuePaise: undefined, reason: "" } : null }
                                : l,
                            ),
                          )
                        }
                      >
                        {t("billing.counter.discount")}
                      </button>
                      <button
                        className="sec" type="button" data-testid={`line-remove-${line.lineId}`} style={{ height: 26 }}
                        onClick={() => setLines((current) => current.filter((l) => l.lineId !== line.lineId))}
                      >
                        {t("billing.counter.removeLine")}
                      </button>
                    </div>

                    {line.discount !== null && (
                      <div style={{ marginTop: 9, padding: "11px 12px", background: "var(--wash)", borderRadius: 6, display: "flex", flexDirection: "column", gap: 9 }}>
                        <div>
                          <label className="tag" htmlFor={`discount-category-${line.lineId}`} style={{ display: "block", marginBottom: 5 }}>
                            {t("billing.counter.discountCategory")}
                          </label>
                          <select
                            id={`discount-category-${line.lineId}`}
                            className="in"
                            style={{ height: 36 }}
                            value={line.discount.category}
                            onChange={(e) =>
                              setLines((current) =>
                                current.map((l) =>
                                  l.lineId === line.lineId && l.discount !== null
                                    ? { ...l, discount: { ...l.discount, category: e.target.value as WireDiscountCategory } }
                                    : l,
                                ),
                              )
                            }
                          >
                            {DISCOUNT_CATEGORIES.map((category) => (
                              <option key={category} value={category}>{t(`billing.discountCategory.${category}`)}</option>
                            ))}
                          </select>
                        </div>
                        <MoneyInput
                          id={`discount-value-${line.lineId}`}
                          label={t("billing.counter.discountValue")}
                          onChange={(paise) =>
                            setLines((current) =>
                              current.map((l) =>
                                l.lineId === line.lineId && l.discount !== null
                                  ? { ...l, discount: { ...l.discount, valuePaise: paise } }
                                  : l,
                              ),
                            )
                          }
                        />
                        <div>
                          <label className="tag" htmlFor={`discount-reason-${line.lineId}`} style={{ display: "block", marginBottom: 5 }}>
                            {t("billing.counter.discountReason")}
                          </label>
                          <input
                            id={`discount-reason-${line.lineId}`}
                            className="in"
                            value={line.discount.reason}
                            onChange={(e) =>
                              setLines((current) =>
                                current.map((l) =>
                                  l.lineId === line.lineId && l.discount !== null
                                    ? { ...l, discount: { ...l.discount, reason: e.target.value } }
                                    : l,
                                ),
                              )
                            }
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {/* ═══ WHY THIS PRICE — only when a benefit actually applied ═══ */}
              {contested.length > 0 && (
                <div
                  data-testid="why-this-price"
                  style={{ marginTop: 12, border: "1px solid var(--green-line)", background: "var(--green-soft)", borderRadius: 7, padding: "11px 13px" }}
                >
                  <span className="tag" style={{ color: "var(--green)" }}>{t("billingSeat.contest.heading")}</span>
                  {contested.map((line) => (
                    <div key={line.lineId} style={{ marginTop: 7, display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 9, fontSize: 12 }}>
                        <span style={{ color: "var(--green)", fontWeight: 600, flexGrow: 1 }}>{line.winner?.reason}</span>
                        <span className="mo" style={{ color: "var(--green)", fontWeight: 600 }}>−{fmtPaise(line.winner?.amountPaise ?? 0)}</span>
                      </div>
                      {/*
                        THE LOSER IS NAMED, STRUCK THROUGH, AND THAT IS THE POINT OF THE PANEL: the
                        clerk can answer "what about my camp slip?" without opening another screen.
                        A hidden loser is a question the counter cannot answer.
                      */}
                      {line.candidates.filter((c) => c !== line.winner && c.rejected === null).map((loser) => (
                        <div key={loser.reason} data-testid={`contest-loser-${line.lineId}`} style={{ display: "flex", alignItems: "baseline", gap: 9, fontSize: 11.5, color: "var(--faint)" }}>
                          <span style={{ textDecoration: "line-through", flexGrow: 1 }}>{loser.reason}</span>
                          <span className="mo" style={{ textDecoration: "line-through" }}>−{fmtPaise(loser.amountPaise)}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                  <p style={{ margin: "9px 0 0", fontSize: 11, color: "var(--dim)", lineHeight: "15px" }}>
                    {t("billingSeat.contest.noStacking")}
                  </p>
                </div>
              )}

              {approvalLines.map((line) => (
                <div
                  key={line.lineId}
                  data-testid={`approval-required-${line.lineId}`}
                  style={{ marginTop: 11, border: "1px solid var(--gold-line)", background: "var(--gold-soft)", borderRadius: 7, padding: "11px 13px" }}
                >
                  <p style={{ margin: 0, fontSize: 12, color: "var(--gold)", fontWeight: 600 }}>
                    {t("billing.counter.approvalRequired", { line: line.serviceName })}
                  </p>
                  <label className="tag" htmlFor={`discount-approval-${line.lineId}`} style={{ display: "block", margin: "9px 0 5px" }}>
                    {t("billing.counter.approvalId")}
                  </label>
                  <input
                    id={`discount-approval-${line.lineId}`}
                    className="in mo"
                    value={discountApprovals[line.lineId] ?? ""}
                    onChange={(e) => setDiscountApprovals((current) => ({ ...current, [line.lineId]: e.target.value }))}
                  />
                </div>
              ))}

              {totals !== null && (
                <div style={{ marginTop: 12, paddingTop: 11, borderTop: "1px solid var(--line)" }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 11, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 14, fontWeight: 600 }}>{t("billing.print.netPayable")}</span>
                    <span style={{ fontSize: 11, color: "var(--faint)" }}>
                      {t("billingSeat.bill.gstNote")}
                    </span>
                    <span className="mo" data-testid="preview-net" style={{ marginLeft: "auto", fontSize: 22, fontWeight: 700 }}>
                      {fmtPaise(totals.netPayablePaise)}
                    </span>
                  </div>
                  {/* The server's own four figures, kept because a cashier asked to explain a total needs them. */}
                  <div style={{ display: "flex", gap: 14, marginTop: 7, flexWrap: "wrap", fontSize: 11, color: "var(--dim)" }}>
                    <span data-testid="preview-gross">{t("billing.print.grossTotal")}: {fmtPaise(totals.grossPaise)}</span>
                    <span data-testid="preview-discount">{t("billing.print.discountTotal")}: {fmtPaise(totals.discountPaise)}</span>
                    <span data-testid="preview-tax">{t("billing.print.tax")}: {fmtPaise(totals.cgstPaise + totals.sgstPaise)}</span>
                    <span data-testid="preview-rounding">{t("billing.print.rounding")}: {fmtPaise(totals.roundingPaise)}</span>
                  </div>
                </div>
              )}

              {/*
                THE FAILURE IS RENDERED WHERE THE FIGURE WOULD HAVE BEEN, because that is where the
                cashier is looking. The sibling seat already does exactly this — `desk-one`'s
                stages.tsx draws a red "The fee could not be quoted: …" box — and `/billing`, the
                screen that actually takes the money, drew nothing at all: a grep for `isError` over
                all 1048 of its lines came back empty.
              */}
              {previewFailed && (
                <div
                  role="alert"
                  data-testid="preview-error"
                  style={{ marginTop: 12, paddingTop: 11, borderTop: "1px solid var(--line)" }}
                >
                  <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: "var(--red)" }}>
                    {t("billingSeat.bill.previewFailed")}
                  </p>
                  <p className="mo" style={{ margin: "4px 0 0", fontSize: 11, color: "var(--faint)" }}>
                    {billingErrorCode(preview.error) ?? ""}
                  </p>
                  {/*
                    THE BUTTON SAYS "retry before issuing" AND THERE WAS NOTHING TO PRESS. The
                    preview query is `retry: false` and polls nothing, so the only way out of a
                    pricing outage was to edit the bill until the key changed — a keycap that lies,
                    written as prose. One control, doing exactly what the copy names.
                  */}
                  <button
                    type="button"
                    className="sec"
                    data-testid="preview-retry"
                    style={{ marginTop: 9 }}
                    onClick={() => { void preview.refetch(); }}
                  >
                    {t("billingSeat.bill.previewRetry")}
                  </button>
                </div>
              )}
            </div>

            {/* ═══ ADD A LINE ═══ */}
            <div className="box" style={{ padding: "15px 16px" }}>
              <label className="tag" htmlFor="counter-service-search" style={{ display: "block", marginBottom: 5 }}>
                {t("billing.counter.addService")}
              </label>
              <input
                id="counter-service-search"
                className="in"
                value={serviceQuery}
                onChange={(e) => setServiceQuery(e.target.value)}
              />
              {serviceMatches.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 7 }}>
                  {serviceMatches.map((service) => (
                    <button
                      key={service.id}
                      type="button"
                      className="sec"
                      data-testid={`add-service-${service.id}`}
                      style={{ justifyContent: "flex-start", gap: 9 }}
                      onClick={() => {
                        setLines((current) => [
                          ...current,
                          { lineId: nextLineId(), serviceId: service.id, serviceName: service.name, qty: 1, discount: null },
                        ]);
                        setServiceQuery("");
                      }}
                    >
                      {service.name}
                      <span className="mo" style={{ fontSize: 11, color: "var(--dim)" }}>{service.code}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* ═══ TAKE PAYMENT ═══ */}
            <div className="box" style={{ padding: "15px 16px" }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                <span style={{ fontSize: 15, fontWeight: 600 }}>{t("billingSeat.pay.heading")}</span>
                <span style={{ fontSize: 11.5, color: "var(--faint)" }}>{t("billingSeat.pay.laneHint")}</span>
              </div>

              {/*
                THE THREE LANES SEED THE EDITOR BELOW, they do not replace it. The artboard draws the
                common bill — one payment, the exact payable — and a cashier should not assemble that
                by hand. Mixed tenders are real and stay reachable; see `TenderEditor`'s `lane` prop.
              */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 9, marginTop: 12 }}>
                {LANE_ORDER.map((mode, i) => (
                  <button
                    key={mode}
                    type="button"
                    data-testid={`lane-${mode}`}
                    className={lane?.mode === mode ? "sec grn" : "sec"}
                    style={{ height: 44, gap: 9, justifyContent: "flex-start" }}
                    onClick={() => { takeLane(mode); }}
                    disabled={payablePaise === null || payablePaise === 0}
                  >
                    <span className="kb">{String(i + 1)}</span>
                    <span style={{ fontWeight: lane?.mode === mode ? 600 : 500 }}>{t(`billing.tender.modes.${mode}`)}</span>
                    <span className="mo" style={{ marginLeft: "auto", fontSize: 11.5 }}>
                      {lane?.mode === mode && payablePaise !== null ? fmtPaise(payablePaise) : "—"}
                    </span>
                  </button>
                ))}
              </div>

              <div style={{ marginTop: 12 }}>
                {/*
                  THE UNKNOWN TRAVELS. This used to pass `payablePaise ?? 0` with the reasoning that
                  nothing could be tendered against the zero because the lanes were dark and `submit`
                  refused — which covered POSTING and not STATING. The editor rendered that zero as a
                  money fact: "Payable: ₹0.00" beside a green "Exact" pill, the settled verdict, on a
                  bill whose price had just failed to load. It now takes the `null` and says `—`.
                */}
                <TenderEditor
                  payablePaise={payablePaise}
                  onChange={(next, drafted) => { setTenders(next); setTenderDrafted(drafted); }}
                  lane={lane}
                />
              </div>

              {/*
                THE SURPLUS BANNER, BEFORE THE MONEY IS TAKEN rather than after. "Whatever is not
                handed back stays on the patient's account as an advance" is a promise the drawer is
                counted on, so the cashier has to read it while they still have the notes in hand.
              */}
              {/* NOT gated on `payablePaise > 0`: a bill the panel covers entirely is priced at ₹0,
                  the lanes are dark, and the amount box is still hand-editable — so ₹0 is the case
                  where an over-tender is PURE cashier error and the warning matters most. */}
              {payablePaise !== null && tenderedPaise > payablePaise && (
                <p data-testid="surplus-banner" className="pill gd" style={{ height: "auto", padding: "9px 11px", marginTop: 11 }}>
                  {t("billingSeat.pay.surplus", { amount: fmtPaise(tenderedPaise - payablePaise) })}
                </p>
              )}

              {panRequired && (
                <div style={{ marginTop: 11, border: "1px solid var(--gold-line)", background: "var(--gold-soft)", borderRadius: 7, padding: "11px 13px" }}>
                  <label className="tag" htmlFor="counter-pan" style={{ display: "block", marginBottom: 5 }}>{t("billing.counter.pan")}</label>
                  <input
                    id="counter-pan"
                    className="in mo"
                    style={{ textTransform: "uppercase" }}
                    value={panNumber}
                    onChange={(e) => setPanNumber(e.target.value)}
                  />
                  <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, marginTop: 9 }}>
                    <input id="counter-form60" type="checkbox" checked={form60} onChange={(e) => setForm60(e.target.checked)} />
                    {t("billing.counter.form60")}
                  </label>
                </div>
              )}

              {remainderPaise > 0 && (
                <div style={{ marginTop: 11, border: "1px solid var(--line)", borderRadius: 7, padding: "11px 13px" }}>
                  <p data-testid="credit-remainder" style={{ margin: 0, fontSize: 12.5, fontWeight: 600 }}>
                    {t("billing.counter.remainder", { amount: fmtPaise(remainderPaise) })}
                  </p>
                  <label className="tag" htmlFor="counter-credit-reason" style={{ display: "block", margin: "9px 0 5px" }}>
                    {t("billing.counter.creditReason")}
                  </label>
                  <input id="counter-credit-reason" className="in" value={creditReason} onChange={(e) => setCreditReason(e.target.value)} />
                  {/* GAP A3 — owner ruling 2026-09-28: every credit is the OWNER's to approve. */}
                  <OwnerCreditAsk
                    draftId={draftId} patientId={resolvedPatientId} amountPaise={remainderPaise} reason={creditReason}
                    amountText={fmtPaise(remainderPaise)} onGranted={onCreditGranted}
                  />
                </div>
              )}

              <ErrorLine message={error} testId="counter-error" />
              {errorCode !== null && (
                <p data-testid="counter-error-code" className="mo" style={{ fontSize: 11, color: "var(--faint)", margin: "5px 0 0" }}>{errorCode}</p>
              )}

              <div style={{ display: "flex", alignItems: "center", gap: 11, marginTop: 13, paddingTop: 12, borderTop: "1px solid var(--line2)", flexWrap: "wrap" }}>
                {/* The LIVE PAYABLE is in the label, because a button that says "Issue" is a button
                    a cashier presses without reading the figure they are about to take. */}
                {/*
                  THE BUTTON SAYS THE FIGURE, AND SAYS SOMETHING ELSE WHEN THERE IS NO FIGURE.

                  A button reading "Issue" is one a cashier presses without reading the amount they
                  are about to take, so the live payable is in the label. But a screenshot of the
                  empty counter showed the consequence: "Take ₹0.00", enabled, on a bill with no
                  lines. Offering to take nothing is not a smaller version of taking money, it is a
                  different act, and pressing it produces a refusal the cashier could have been
                  spared.

                  A PANEL BILL IS THE EXCEPTION and it is why this is not simply disabled at zero:
                  when the payer covers the whole amount the payable IS ₹0.00 and the invoice still
                  has to be issued. So the label distinguishes the two — nothing to bill yet, versus
                  nothing to collect — and only the first is refused.

                  AND "NOTHING TO COLLECT" IS A CLAIM ABOUT THE SERVER'S FIGURE, so it is reachable
                  only through `payablePaise`. An unpriced draft now says which kind of unpriced it
                  is — refused, or still pricing — instead of offering to issue at a zero this
                  screen made up. That covers the in-flight window on every edit too: the debounced
                  key change emptied `preview.data`, so the button flashed "Issue — nothing to
                  collect" mid-typing on the perfectly happy path.
                */}
                <SubmitButton
                  data-testid="submit-invoice"
                  className="pri"
                  disabled={lines.length === 0 || payablePaise === null}
                  onClick={(k) => submit(k)}
                >
                  {lines.length === 0
                    ? t("billingSeat.pay.nothingToBill")
                    : previewFailed
                      ? t("billingSeat.pay.priceUnknown")
                      : payablePaise === null
                        ? t("billingSeat.pay.pricing")
                        : payablePaise === 0
                          ? t("billingSeat.pay.issueNoCollection")
                          : t("billingSeat.pay.take", { amount: fmtPaise(payablePaise) })}
                </SubmitButton>
                <span style={{ marginLeft: "auto", fontSize: 11.5, color: "var(--faint)" }}>
                  {t("billingSeat.pay.printsNote")}
                </span>
              </div>
            </div>
          </div>

          {/* ═══ SCHEME RAIL ═══ */}
          <div style={{ width: 296, flexShrink: 0, display: "flex", flexDirection: "column", gap: 11 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 9 }}>
              <span className="tag">{t("billingSeat.schemes.heading")}</span>
              <span style={{ fontSize: 11, color: "var(--faint)" }}>{t("billingSeat.schemes.hint")}</span>
            </div>

            <div className="box" style={{ padding: 13 }}>
              <label className="tag" htmlFor="counter-coupons" style={{ display: "block", marginBottom: 5 }}>
                {t("billing.counter.coupons")}
              </label>
              <input
                id="counter-coupons" data-testid="counter-coupons" className="in"
                value={couponText} onChange={(e) => setCouponText(e.target.value)}
                placeholder={t("billing.counter.couponsHint")}
              />
              <label className="tag" htmlFor="counter-referral" style={{ display: "block", margin: "11px 0 5px" }}>
                {t("billing.counter.partnerSlip")}
              </label>
              <input
                id="counter-referral" data-testid="counter-referral" className="in mo"
                value={attributionCode} onChange={(e) => setAttributionCode(e.target.value)}
              />
            </div>

            {/* ═══ THE PANEL CARD — the first surface ever to read `patient_coverages` ═══ */}
            <div className="box" style={{ padding: 13 }} data-testid="panel-card">
              <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>{t("billingSeat.schemes.corporate")}</span>
                <span className={panelPays ? "pill on" : "pill"} style={{ marginLeft: "auto" }}>
                  {panelPays ? t("billingSeat.schemes.panelPayer") : t("billingSeat.schemes.selfPay")}
                </span>
              </div>
              <p style={{ margin: "7px 0 0", fontSize: 11, color: "var(--dim)", lineHeight: "15px" }}>
                {panel === null
                  ? t("billingSeat.schemes.noPanel")
                  : [panel.payerName, panel.employeeId === null ? null : t("billingSeat.schemes.employee", { id: panel.employeeId })]
                    .filter((x) => x !== null).join(" · ")}
              </p>
              {/*
                "Nothing to collect at this counter" is a claim about MONEY, and it was gated on
                `panelPays` alone — a registration intent. A panel bill prices at FULL GROSS, so
                this line printed in green over a net the same screen was rendering as
                "Take ₹560.00", and the cashier who reads the green line as the verdict collects
                nothing and issues the bill on credit. It now reads the server's own figure through
                `collectablePaise`, states the amount when there IS one, and says NOTHING while that
                figure is unknown — silence is the only honest thing to print over a price we have
                not got.
              */}
              {panelPays && collectablePaise === 0 && (
                <p className="mo" style={{ margin: "7px 0 0", fontSize: 12, fontWeight: 600, color: "var(--green)" }}>
                  {t("billingSeat.schemes.nothingToCollect")}
                </p>
              )}
              {panelPays && collectablePaise !== null && collectablePaise > 0 && (
                <p
                  className="mo"
                  data-testid="panel-still-payable"
                  style={{ margin: "7px 0 0", fontSize: 12, fontWeight: 600, color: "var(--gold)" }}
                >
                  {t("billingSeat.schemes.panelStillPayable", { amount: fmtPaise(collectablePaise) })}
                </p>
              )}
            </div>

            {/* What is left on a bundle — the question a patient actually asks. */}
            {(priced?.balances ?? []).length > 0 && (
              <div className="box" data-testid="counter-balances" style={{ padding: 13 }}>
                <span className="tag">{t("billingSeat.schemes.package")}</span>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                  {(priced?.balances ?? []).map((b) => (
                    <div key={b.benefitKey} data-testid={`balance-${b.benefitKey}`} style={{ display: "flex", alignItems: "baseline", gap: 8, fontSize: 12 }}>
                      <span style={{ fontWeight: 500, flexGrow: 1 }}>{b.title}</span>
                      <span data-testid={`balance-left-${b.benefitKey}`} className="mo" style={{ color: "var(--dim)" }}>
                        {b.unit === "paise"
                          ? t("billing.counter.balanceMoney", { left: fmtPaise(b.remainingQty), granted: fmtPaise(b.grantedQty) })
                          : t("billing.counter.balanceCount", { left: b.remainingQty, granted: b.grantedQty })}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <p style={{ margin: 0, fontSize: 11, color: "var(--faint)", lineHeight: "15px" }}>
              {t("billingSeat.schemes.footer")}
            </p>
          </div>
        </div>
      </div>

      {/*
        FD-27 — `DeskModal` rather than Desk One's `Sheet`: `.ovl` is a `.d1`-only selector with no
        `.pp` twin (`desk-one.css:162`), so the desk's own overlay shell would render unpositioned
        and unscrimmed on this screen. `DeskModal` is the `.pp` primitive and brings the dialog
        semantics with it.
      */}
      <DeskModal
        open={papersOpen}
        onClose={() => { setPapersOpen(false); }}
        title={`Papers for this visit`}
        titleId="counter-papers-title"
        testId="counter-papers-sheet"
        width={620}
      >
        {papersOpen && encounterId.trim() !== "" ? (
          <PapersSheet encounterId={encounterId.trim()} when={null} />
        ) : null}
      </DeskModal>

      <AgentDock
        answer={copilot.answer}
        log={log}
        onAsk={copilot.ask}
        placeholder={t("billingSeat.agent.placeholder")}
        idle={t("billingSeat.agent.idle")}
        panel={copilot.report === null ? undefined : (
          <CopilotReport report={copilot.report} onDismiss={copilot.dismissReport} />
        )}
      />
    </PaperScreen>
  );
}
