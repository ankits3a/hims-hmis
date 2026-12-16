import { useTranslation } from "react-i18next";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../../lib/auth";
import { usePatientInHandOptional } from "../../lib/patient-in-hand";
import { newIdempotencyKey, api } from "../../lib/api";
import {
  getOpdConfig, putCounterFlow, listDepartments, listQueueSummary, opdErrorMessage,
  triage, walkIn, joinQueue, bookAppointment, todayIst, patientTimeline,
} from "../../lib/opd-api";
import type { WireMoveTender, WireSlot } from "../../lib/opd-api";
import { fetchFeeQuote, issueInvoice, billingErrorMessage, fetchCurrentSession, listDues } from "../../lib/billing-api";
import type { TenderMode } from "../../lib/billing-api";
import { fetchRecognition } from "../../lib/membership-api";
import { fetchDesk } from "../../lib/desk-api";
import { fetchOpdUnits } from "../../lib/roster-api";
import { useDoctorLabel } from "../../lib/use-doctor-label";
import {
  ageOf, ageYearsOf, billOf, deptQueues, firstFreeDoctor, inHall, initialsOf, invoiceLinesOf, istClock, istDateLabel,
  laneOf, flowOf, LANE_TEXT, logged, openVisitsToday, rs, SEAT_LABEL, SEAT_ROUTE, SEATS, shortestLine, shouldJoinNow,
  seatHasStage, sexLetter, stageForSeat, tokenLabel, waitMinutes,
} from "./model";
import type { Lane, LogLine, Seat } from "./model";
import { DeskProvider, emptySession, EMPTY_FORM, formAgeYears, allergiesOf, registerBodyOf } from "./session";
import type { DeskApi, Person, Session } from "./session";
import { Dossier } from "./dossier";
import { Dock } from "./dock";
import { Overlays } from "./overlays";
import { Stage } from "./stages";
import "../../styles/paper-pine.css";
import "./desk-one.css";

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * DESK ONE — ONE SCREEN, ONE PERSON AT THE COUNTER, THREE STAGES OF THE SAME SESSION
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Built to the owner's artifact (claude.ai/code/artifact/80a2bb44-…, "Desk One") after the owner
 * ruled twice on the screens this replaces: *"you can remove your old design and keep the new
 * design"*, and then *"remove the old design.. let's start from fresh because things are not
 * landing what I am looking for."* So the three front-desk routes are gone and this is the one.
 *
 * ═══ WHAT WAS WRONG WITH WHAT CAME BEFORE, IN ONE PARAGRAPH ═══
 *
 * `/registration`, `/appointment` and `/counter` were three screens for one person's one job. A
 * clerk registering a walk-in lost the patient's context on every hop — FD-2's diagnosis measured
 * it at three route changes per patient — and the appointment ended up as a FIELD on a
 * registration form, which is the thing the owner rejected by name: *"the appointment is a STAGE,
 * not a field."* Here the person in hand lives in the left column for the whole visit and the
 * stage changes underneath them. Nothing is re-found; `Esc` is the only thing that clears the desk.
 *
 * ═══ THE FOUR RULES THE ARTIFACT'S OWN LEGEND SETS, AND WHERE EACH ONE LIVES ═══
 *
 *   "The dossier"          the left column IS the session      → `dossier.tsx`
 *   "Live bill"            pricing is a column, not a stage    → `model.ts:billOf`, off the server's draft
 *   "Speaks-on-dark"       the machine only ever talks on pine → `.agchip` in `desk-one.css`, no light variant
 *   "Match reasons"        a reason, never a percentage        → `patients-api.ts:matchReasonKeys`
 *
 * ═══ EVERY NUMBER ON THIS SCREEN IS THE SERVER'S ═══
 *
 * The artifact ships a `DEPT` table with invented fees and queue depths, because a prototype has to
 * show something. None of it survives here. Waits are `waitingCount × avgConsultMinutes` from
 * `GET /opd/queues/summary`; the fee is the priced draft from `GET /billing/visits/:id/fee-quote`;
 * the ₹0 review visit is the server's `freeReason`, not a client rule; the lock pill reads and
 * writes `opd_config`. Where the artifact drew something the hospital has no data for — a per
 * department consultation fee — the screen shows what is true instead (one flat consult fee) rather
 * than a plausible number, because a plausible number at a cash counter is the worst kind.
 */

/** One draft id per visit, not per attempt: a retry must price identically, not mint a new draft. */
function newDraftId(): string {
  return `d1-${String(Date.now())}-${Math.random().toString(36).slice(2, 10)}`;
}

/** `Desk One` needs a person's own day figures; `/me/desk` already computes them per permission. */
const DAY_STAT_LABELS: Record<string, string> = {
  "desk.patients.registered": "registered",
  "desk.billing.collected": "collected",
  "desk.billing.receipts": "receipts",
  "desk.opd.opened": "visits opened",
};

/**
 * How long the desk waits after the last keystroke before it spends a model call. Longer than the
 * search box's 180 ms on purpose: that one costs a database index, this one costs money and a
 * provider's burst allowance. See `runTriage` for what the absence of this measured.
 */
const TRIAGE_DEBOUNCE_MS = 400;

/**
 * ═══ FD-26 — ONE COMPONENT, FOUR DOORS ═══
 *
 * `seat` defaults to `"counter"` and every branch below is written `seat === "counter" ? <what
 * shipped> : <the seat's>`, never the other way round. That ordering is the guard, not a style:
 * it means the whole of `/counter` is still reachable by reading the true arm, and a revert pair on
 * any seat branch leaves the ten desk-one suites green. See `model.ts`'s `Seat` block for why the
 * three seats are a projection of this screen rather than three more screens.
 */
export function DeskOne({ seat = "counter" }: { seat?: Seat } = {}): React.ReactElement {
  /*
    FD-11 — `useTranslation()` here is the SUBSCRIPTION, not a convenience. Reading
    `i18next.language` in the render body without it stamps the right value on first mount and then
    never updates: `i18next` is a module singleton and changing the language re-renders only the
    components that subscribed. `LoginScreen` gets this for free because it calls `t()` at its top
    level; the desk's `t()` calls all live in child components, so the root re-rendered for every
    reason EXCEPT the one this attribute exists for. Caught by the test, not by reasoning.
  */
  const { i18n, t } = useTranslation();
  const { username, can, logout } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { new?: boolean };
  /*
    ═══ FD-26 — THE PATIENT WALKS FROM CHAIR TO CHAIR, AND THE `Optional` IS LOAD-BEARING ═══

    Three seats mean three routes, and a route change tears this component down. Without a carrier
    the clerk at the booking desk would have to search for the person the registration clerk just
    registered — the exact "three route changes per patient" FD-2 measured and FD-9 deleted, coming
    back in through the door the owner opened. `PatientInHand` is that carrier and it already exists:
    ids only, never a name (a cached name survives a merge and the record does not), in
    `sessionStorage` so it survives a refresh and not a shift change.

    `Optional` because the ten desk-one suites mount this component without the provider. A desk
    with no carrier keeps every behaviour it had — it simply does not hand off.
  */
  const carrier = usePatientInHandOptional();
  const [s, setS] = useState<Session>(emptySession);
  const [clock, setClock] = useState(() => istClock());
  const serviceDate = todayIst();

  const patch = useCallback((next: Partial<Session>) => {
    setS((prev) => ({ ...prev, ...next }));
  }, []);

  const note = useCallback((text: string, kind: LogLine["kind"] = "did") => {
    setS((prev) => ({ ...prev, log: logged(prev.log, text, kind) }));
  }, []);

  /* ── the clock ticks in IST, because a desk clock in the browser's zone is a wrong clock ── */
  useEffect(() => {
    const id = setInterval(() => setClock(istClock()), 15_000);
    return () => clearInterval(id);
  }, []);

  /* ══════════ server reads ══════════ */

  const config = useQuery({ queryKey: ["d1", "opd-config"], queryFn: getOpdConfig });
  const departments = useQuery({ queryKey: ["d1", "departments"], queryFn: listDepartments });
  /*
   * The board is the one read that goes stale on its own — somebody else's counter seats a patient
   * and this desk's wait figures are wrong. 20 s is the artifact's "live board" without polling a
   * fifteen-person hospital into the ground.
   */
  const summaries = useQuery({
    queryKey: ["d1", "summary", serviceDate],
    queryFn: () => listQueueSummary(serviceDate),
    refetchInterval: 20_000,
  });
  /*
   * 20-U U7 — WHICH UNIT HOLDS TODAY'S OPD, from the roster's published calendar. Read-only: the
   * queue is still doctor-days and nothing here seats anybody. A seat without `roster.read` does not
   * ask; a failed read or a department that runs no units draws nothing on its card.
   */
  const doctorLabel = useDoctorLabel(serviceDate);
  const opdUnits = useQuery({
    queryKey: ["d1", "opd-units", serviceDate],
    queryFn: () => fetchOpdUnits(serviceDate),
    enabled: can("roster.read"),
    staleTime: 5 * 60_000,
  });
  /*
    ═══ FD-26 — THE MONEY READS BELONG TO THE SEATS THAT TAKE MONEY ═══

    A registration clerk holds `patients.register` and nothing billing. Firing the drawer, the dues
    and the recognition reads on their screen buys three 403s per patient, a red console and a
    header pill that has to say something about a drawer they cannot open. This is the one thing
    FD-25's separate screens genuinely bought by being separate, and it is kept.

    `/counter` is unaffected: `seat === "counter"` satisfies every clause.
   */
  const takesMoney = seat === "counter" || seat === "billing";
  const cash = useQuery({
    queryKey: ["d1", "cash-session"],
    queryFn: fetchCurrentSession,
    enabled: takesMoney,
  });
  const day = useQuery({ queryKey: ["d1", "my-desk", serviceDate], queryFn: () => fetchDesk() });

  const encounterId = s.visit?.encounterId ?? null;
  const quote = useQuery({
    queryKey: ["d1", "quote", encounterId, s.coupons.join(","), s.attributionCode],
    queryFn: () => fetchFeeQuote(encounterId!, s.coupons, s.attributionCode === "" ? undefined : s.attributionCode),
    enabled: encounterId !== null,
  });

  /**
   * FD-14 — WHAT THIS PERSON ALREADY OWES, read beside the patient rather than on another screen.
   *
   * The artboard calls it "On their account" and it is the number that changes what the clerk says
   * out loud before quoting today's figure. It lived only on `/billing/dues`, so finding it meant
   * leaving the patient — which at a counter means not looking.
   */
  const dues = useQuery({
    queryKey: ["d1", "dues", s.person?.id ?? null],
    queryFn: () => listDues(s.person!.id),
    enabled: s.person !== null && takesMoney,
    staleTime: 30_000,
  });

  const recognition = useQuery({
    queryKey: ["d1", "recognition", s.person?.id ?? null],
    queryFn: () => fetchRecognition({ patientId: s.person!.id }),
    enabled: s.person !== null && takesMoney && can("membership.instrument.recognise"),
    retry: false,
  });

  /**
   * ═══ DESK-FIXES A/B — THE VISIT THAT IS ALREADY OPEN TODAY ═══
   *
   * Real-Chromium walk, 2026-09-28: the desk printed MED-1 stamped UNPAID, the clerk cleared the
   * desk, searched the patient again — and the desk offered a NEW seating while Bill said "Nothing to
   * bill yet". A referral the GM doctor had just opened into Ophthalmology was invisible the same way.
   * Both visits were on the server; the desk simply never asked. It asks now: the patient's own
   * timeline (the dossier's query key, so the history rail and this read are one request), filtered
   * to today's un-ended visits, and — on the seats that take money — each one's fee quote, which is
   * where the token, the ledger's money verdict and a referral's free window already live.
   */
  const personId = s.person?.id ?? null;
  const timeline = useQuery({
    queryKey: ["d1", "timeline", personId],
    queryFn: () => patientTimeline(personId!),
    enabled: personId !== null,
    staleTime: 60_000,
    retry: false,
  });
  const openVisitList = useMemo(
    () => openVisitsToday(timeline.data?.items ?? [], serviceDate),
    [timeline.data, serviceDate],
  );
  const openQuotes = useQueries({
    queries: openVisitList.map((v) => ({
      queryKey: ["d1", "open-quote", v.encounterId],
      queryFn: () => fetchFeeQuote(v.encounterId),
      enabled: takesMoney,
      staleTime: 0,
      retry: false,
    })),
  });
  const openVisits = openVisitList.map((v, i) => ({ visit: v, quote: openQuotes[i]?.data ?? null }));

  const lane: Lane = config.data === undefined ? "F1" : laneOf(config.data);
  const queues = useMemo(
    () => deptQueues(summaries.data?.items ?? [], departments.data?.items ?? []),
    [summaries.data, departments.data],
  );
  /*
    "N waiting" is EVERYBODY IN THE HALL — both queues, because a patient sitting at the vitals bay
    is a person waiting whatever they are waiting for, and a header figure that excluded them would
    read 0 in a hall with five people in it. The per-doctor rows below split the two.
  */
  const waiting = useMemo(
    () => (summaries.data?.items ?? []).reduce((a, d) => a + inHall(d), 0),
    [summaries.data],
  );

  /**
   * THE MONEY IS TAKEN — and all three lawful exits count. `issued` is this desk's own settlement;
   * a FREE quote has nothing to collect and never will; and the quote's own `intendedPayer` is not
   * consulted here because a panel patient still leaves an invoice behind.
   */
  const bill = billOf(quote.data ?? null);
  /*
    DESK-FIXES A — a fourth lawful exit: the visit's fee is ALREADY on a live invoice (the quote asks
    FD-27's own duplicate guard). Only reachable by reopening today's visit; without it the bill stage
    offered CASH for a fee the server would refuse as `duplicate_invoice_refused`.
  */
  const alreadyBilled = quote.data?.alreadyBilled ?? null;
  const moneyTaken = s.issued !== null || (quote.data !== undefined && (bill.free || alreadyBilled !== null));

  /* ══════════ the deferred join — RC-4's rule, and it fires here and nowhere else ══════════ */
  useEffect(() => {
    if (!shouldJoinNow(lane, s.visit, moneyTaken)) return;
    const target = s.visit!;
    setS((prev) => (prev.visit === null ? prev : { ...prev, visit: { ...prev.visit, joining: true } }));
    void joinQueue(target.encounterId).then(
      (r) => {
        setS((prev) => {
          if (prev.visit?.encounterId !== target.encounterId) return prev;
          return {
            ...prev,
            visit: { ...prev.visit, joining: false, tokenNo: r.tokenNo, joinError: null },
            log: logged(prev.log, `token ${String(r.tokenNo)} released PAID — bill-first lane`, "ok"),
          };
        });
        void qc.invalidateQueries({ queryKey: ["d1", "summary"] });
      },
      (e: unknown) => {
        setS((prev) => {
          if (prev.visit?.encounterId !== target.encounterId) return prev;
          const message = opdErrorMessage(e);
          return {
            ...prev,
            visit: { ...prev.visit, joining: false, joinError: message },
            log: logged(prev.log, `queue join REFUSED — ${message}`, "err"),
          };
        });
      },
    );
  }, [lane, s.visit, moneyTaken, qc]);

  /* ══════════ actions ══════════ */

  /**
   * ═══ THE PERSON GOES INTO THE COLUMN AND THE DESK MOVES ON IN THE SAME BEAT ═══
   *
   * The search row carries no address and the dossier has to say whether one is missing — that is a
   * follow-up task the counter owns. So the detail read is fired here and lands into the column when
   * it lands: the clerk is never made to WAIT for a field that changes nothing about what they do
   * next. If it is refused (a confidential row without the permission) the column simply keeps what
   * the search hit already said, which is the truthful fallback rather than a blank.
   */
  const hold = useCallback((person: Person) => {
    setS((prev) => ({
      ...prev,
      person,
      enrolling: false,
      duplicates: null,
      /*
        #1208 D6 — the search is KEPT, not cleared: a wrong pick is undone with Esc, and Esc puts the
        clerk back on the same text and the same result list (`clearDesk`). The find box is not on
        screen while somebody is held, so keeping it shows nothing that should not be seen.
      */
      preview: null,
      stage: stageForSeat(seat, "appointment"),
      /*
        ═══ FD-15 — THE FACE BELONGS TO THE PERSON, AND IT IS CLEARED BEFORE IT IS LOADED ═══

        Cleared synchronously so there is no frame in which the previous patient's face is shown
        against this one, and so that a patient with NO photo on file cannot inherit a stale one.

        HONESTLY SCOPED, because a mutant made me check rather than assume: today no route reaches
        this line carrying somebody else's face. `clearDesk` already empties the session, and the
        other caller — "this is them" on the duplicate list — passes a photo the clerk just took OF
        THE PERSON STANDING THERE, which the existing record is being asserted to be. So this is a
        GUARD against a leak that is currently unreachable, not a fix for a live one, and no test
        below claims otherwise. It stays because `hold` is the general "put a person in hand" door
        and the next caller through it will not necessarily have cleared the desk first.
      */
      photo: null,
      startedAt: Date.now(),
      log: logged(prev.log, `file open — ${person.name} · ${person.uhid}`),
    }));
    /* DESK-FIXES A — a visit this desk opened a minute ago must not be hidden by a cached timeline. */
    void qc.invalidateQueries({ queryKey: ["d1", "timeline", person.id] });
    void api<{ patient: { dob: string | null; phone: string | null; addressLine: string | null } }>(
      "GET", `/patients/${encodeURIComponent(person.id)}`,
    ).then(
      (detail) => {
        setS((prev) => (prev.person?.id !== person.id ? prev : {
          ...prev,
          person: {
            ...prev.person,
            dob: detail.patient.dob ?? prev.person.dob,
            phone: detail.patient.phone ?? prev.person.phone,
            hasAddress: (detail.patient.addressLine ?? "").trim() !== "",
          },
          log: (detail.patient.addressLine ?? "").trim() === ""
            ? logged(prev.log, `${person.name} has no address on record — ask, and amend it here`, "warn")
            : prev.log,
        }));
      },
      () => { /* the search hit's fields stand; a refused detail read is not this desk's problem */ },
    );

    /*
      ═══ FD-15 — A STORED PHOTO IS READ BACK, WHICH IS WHY IT LOOKED LIKE IT NEVER SAVED ═══

      The owner reported the photo "not getting saved". It WAS saving — `PUT /patients/:id/photo`
      answers 200 and the row is written — but nothing ever fetched it again, so the next time that
      patient was held the panel was empty and the face was gone. Saved and invisible is
      indistinguishable from not saved, and the clerk is right to call that broken.

      `hasPhoto` on the search hit is not consulted deliberately: it is a snapshot from the moment
      the row was searched, and a photo taken by another counter a minute ago would be missed. A 404
      is the ordinary answer for a patient with no photo and is swallowed exactly like the detail
      read above.
    */
    void (async () => {
      const { getPatientPhoto } = await import("../../lib/patients-api");
      try {
        const stored = await getPatientPhoto(person.id);
        /* DESK-FIXES F — "no photo" is a 204 now, an ordinary answer rather than a red 404. */
        if (stored === null) return;
        setS((prev) => (prev.person?.id !== person.id ? prev : {
          ...prev,
          photo: `data:${stored.mimeType};base64,${stored.imageBase64}`,
        }));
      } catch {
        /* no photo on file is the common case, not an error worth a line in the log */
      }
    })();
  }, [seat, qc]);

  /**
   * ═══ FD-14 — THE FACE: HELD WHILE ENROLLING, UPLOADED THE MOMENT THERE IS SOMEBODY TO ATTACH IT TO ═══
   *
   * `PUT /patients/:id/photo` needs a patient id, and during enrolment there is not one yet — the
   * UHID is precisely what registration is on its way to allocating. So the data URL lives on the
   * session and `enrol` posts it after the row exists. With a patient already in hand there is
   * nothing to wait for and it uploads at once.
   *
   * A FAILED UPLOAD NEVER LOSES THE PICTURE. It stays on the session and the log says what happened,
   * because the clerk cannot ask the patient to sit down again and the retake button is right there.
   */
  const setPhoto = useCallback((dataUrl: string | null) => {
    setS((prev) => ({ ...prev, photo: dataUrl }));
    const person = s.person;
    if (dataUrl === null || person === null) return;
    void (async () => {
      const { putPatientPhoto } = await import("../../lib/patients-api");
      const { base64Of } = await import("./photo");
      try {
        await putPatientPhoto(person.id, base64Of(dataUrl));
        setS((prev) => ({ ...prev, log: logged(prev.log, `photo saved for ${person.name}`) }));
      } catch {
        setS((prev) => ({ ...prev, log: logged(prev.log, "the photo could not be saved — it is still on screen, try again", "warn") }));
      }
    })();
  }, [s.person]);

  /**
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   * FD-26 — THE HANDOFF: THE PERSON SURVIVES THE WALK BETWEEN CHAIRS
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   *
   * Two halves, both dead on `/counter` — where one clerk does all three stages in one mount and
   * there is no walk to survive.
   *
   * MIRROR: whoever is in hand goes into `PatientInHand` as an ID. Not a name: a cached name
   * outlives a merge and the record does not, and a stale label is exactly how a wrong-patient
   * event becomes invisible (`lib/patient-in-hand.tsx`'s own ruling, inherited rather than
   * re-argued).
   *
   * RESTORE: on arrival, an id in the carrier and an empty desk means the clerk walked here holding
   * somebody. Read the row and seat them. It fires ONCE per mount — `restored` is a ref, not state,
   * so re-renders cannot re-trigger it — because after the first attempt `clearDesk` (Esc) must be
   * able to empty the desk and have it STAY empty. Without that latch Escape would be undone by the
   * next render and the desk could not be cleared at all.
   */
  const restored = useRef(false);
  useEffect(() => {
    if (seat === "counter" || carrier === null) return;
    if (s.person === null) return;
    if (carrier.inHand?.patientId === s.person.id) return;
    carrier.takePatient(s.person.id);
  }, [seat, carrier, s.person]);

  useEffect(() => {
    if (seat === "counter" || carrier === null) return;
    if (restored.current) return;
    restored.current = true;
    const held = carrier.inHand;
    if (held === null) return;
    void api<{ patient: {
      id: string; uhid: string; name: string | null; alias: string | null;
      administrativeGender: string; dob: string | null; phone: string | null; addressLine: string | null;
    } }>("GET", `/patients/${encodeURIComponent(held.patientId)}`).then(
      (detail) => {
        const p = detail.patient;
        setS((prev) => (prev.person !== null || prev.enrolling ? prev : {
          ...prev,
          person: {
            id: p.id,
            uhid: p.uhid,
            /* A sealed row hands over its alias and no name; the desk shows what it was allowed. */
            name: p.name ?? p.alias ?? p.uhid,
            phone: p.phone,
            gender: p.administrativeGender,
            dob: p.dob,
            hasAddress: (p.addressLine ?? "").trim() !== "",
            justRegistered: false,
          },
          stage: stageForSeat(seat, "appointment"),
          startedAt: Date.now(),
          log: logged(prev.log, `${p.name ?? p.uhid} walked here from the last desk — still in hand`),
        }));
      },
      /*
        A REFUSED READ RELEASES THE CARRIER RATHER THAN RETRYING. The likely cause is a permission
        this seat does not hold or a row that has been merged away; either way an id that cannot be
        read is an id that must not sit in storage waiting to be re-tried on every seat the clerk
        opens for the rest of the shift.
      */
      () => { carrier.release(); },
    );
  }, [seat, carrier]);

  const startEnrolment = useCallback(() => {
    /*
      ═══ FD-26 — "NEW WALK-IN" ON A CHAIR THAT DOES NOT REGISTER IS A WALK, NOT A REFUSAL ═══

      The booking clerk and the cashier both meet people who are not on file. Their seats have no
      register stage, so opening the enrolment form here would either show a form the seat cannot
      submit or — via `stageForSeat` — silently land them somewhere they did not ask for. Sending
      them to the chair that DOES register, with the form already up, is the honest answer, and
      `?new=true` is the one-shot the registration seat already knows how to consume.
    */
    if (!seatHasStage(seat, "register")) {
      void navigate({ to: "/registration", search: { new: true }, replace: false });
      return;
    }
    setS((prev) => ({
      ...prev,
      enrolling: true, person: null, duplicates: null, stage: stageForSeat(seat, "register"),
      // FD-15 — the previous patient's face must not follow the clerk into a new registration
      photo: null,
      form: { ...EMPTY_FORM, name: prev.query.replace(/\d/g, "").trim(), phone: /^\d{6,}$/.test(prev.query.replace(/\s/g, "")) ? prev.query.replace(/\s/g, "") : "" },
      startedAt: Date.now(),
    }));
  }, [seat, navigate]);

  /*
    F4 FROM ANYWHERE IN THE APP LANDS HERE WITH THE FORM UP, and the flag is consumed once: a
    replace-navigate clears it, so a second F4 retriggers rather than being swallowed by a URL that
    still says `new=true`.

    FD-26 — the flag is consumed against THIS seat's route, not `/counter`: `/registration` takes the
    same parameter, and replacing it with `/counter` would teleport a registration clerk to a
    different chair the instant they pressed the key that means "a new patient is in front of me".
  */
  useEffect(() => {
    if (search.new !== true) return;
    startEnrolment();
    void navigate({ to: SEAT_ROUTE[seat] as "/counter", search: {}, replace: true });
  }, [search.new, startEnrolment, navigate, seat]);

  /**
   * ═══ REGISTRATION ENDS AT THE UHID ═══
   *
   * `POST /patients` and NOT `POST /opd/walk-in`: the walk-in body demands a department and a
   * doctor, which is precisely how the appointment became a field on the enrolment form. The
   * duplicate warning is a WARNING — a second real Asha Devi on a shared family phone must be
   * registrable, and a desk that cannot register her learns to invent phone numbers instead.
   */
  const enrol = useCallback(async (acknowledgeDuplicates = false) => {
    const f = s.form;
    /* DESK-FIXES E — the server refuses `age_or_dob_required`; the form gate is the same rule. */
    if (f.name.trim() === "" || f.sex === "" || formAgeYears(f) === null) return;
    patch({ busy: "enrol", error: null });
    const { registerPatient, duplicateCandidates } = await import("../../lib/patients-api");
    try {
      const heldPhoto = s.photo;
      /*
        FD-25 — THE BODY IS BUILT BY `registerBodyOf`, WHICH IS NOW SHARED WITH `/registration`.

        Ninety lines of field mapping used to live here, and while one screen registered patients
        that was the right place for it. Three seats register patients. A mapping that exists twice
        is a mapping that will disagree, and the two defects the move exposed — a confidential
        registration that could not succeed, and four guardian authorities nobody ever sent — are
        what disagreeing had already cost before a second copy existed. The rules it keeps (FD-12's
        omitted-key discipline, `dob_or_age`, the self-declared ABHA) are documented on the function.
      */
      const res = await registerPatient(registerBodyOf(f, { acknowledgeDuplicates }));
      setS((prev) => ({
        ...prev,
        busy: null,
        duplicates: null,
        enrolling: false,
        stage: stageForSeat(seat, "appointment"),
        /*
          READ BACK, never reconstructed from the form. The server derived a dob from `ageYears`
          (`registration.ts:87`) and normalised the phone; taking its answer means the dossier shows
          the row that exists rather than the row this screen asked for.
        */
        person: {
          id: res.patient.id,
          uhid: res.patient.uhid,
          name: res.patient.name,
          phone: res.patient.phone,
          gender: f.sex,
          dob: res.patient.dob,
          hasAddress: (res.patient.addressLine ?? "").trim() !== "",
          justRegistered: true,
          // The relative the clerk just typed (the form sends it only with both name and relation).
          guardian: f.guardianName.trim() !== "" && f.guardianRelationship !== ""
            ? { name: f.guardianName.trim(), relation: f.guardianRelationship }
            : null,
        },
        log: logged(prev.log, `registered — ${res.patient.uhid} allocated to ${res.patient.name}`, "ok"),
      }));
      void qc.invalidateQueries({ queryKey: ["d1", "my-desk"] });

      /*
        ═══ FD-14 — THE FACE FOLLOWS THE UHID ═══

        Now, and not before: `PUT /patients/:id/photo` needs a patient, and until this line there
        was not one. The upload is deliberately NOT awaited into the registration result — a photo
        that fails to store must not make a successful registration look failed, and the picture is
        still on screen with a retake button under it either way.
      */
      if (heldPhoto !== null) {
        void (async () => {
          const { putPatientPhoto } = await import("../../lib/patients-api");
          const { base64Of } = await import("./photo");
          try {
            await putPatientPhoto(res.patient.id, base64Of(heldPhoto));
            setS((prev) => ({ ...prev, log: logged(prev.log, `photo saved for ${res.patient.name}`) }));
          } catch {
            setS((prev) => ({ ...prev, log: logged(prev.log, "the photo could not be saved — it is still on screen, try again", "warn") }));
          }
        })();
      }

      /*
        ═══ ABDM S1 — THE ABHA ABDM CONFIRMED BEFORE THE UHID EXISTED IS LINKED NOW ═══

        The form carried the number as `self_declared` (the counter can never say `verified`); the
        link is where the SERVER stamps it verified from ABDM's answer. Not awaited into the
        registration for the photo's reason: a link that fails must not make a successful
        registration look failed — the patient is registered either way, and the log says which.
      */
      /*
        ═══ THE ALLERGIES TOLD AT THE COUNTER FOLLOW THE UHID (owner, 2026-10-01) ═══

        Not awaited into the registration for the photo's reason, and STATED when one fails: a clerk
        who typed an allergen must not believe it is on the record when it is not.
      */
      const told = allergiesOf(f);
      if (told.length > 0) {
        void (async () => {
          const { addAllergy } = await import("../../lib/patients-api");
          for (const a of told) {
            try {
              await addAllergy(res.patient.id, {
                substance: a.substance, severity: a.severity, source: "registration",
                ...(a.saltId !== null || a.allergenClass !== null ? { saltId: a.saltId, allergenClass: a.allergenClass } : {}),
              });
              setS((prev) => ({ ...prev, log: logged(prev.log, `allergy recorded — ${a.substance}`, "ok") }));
            } catch {
              setS((prev) => ({ ...prev, log: logged(prev.log, `the allergy "${a.substance}" could not be saved — add it from the patient's profile`, "warn") }));
            }
          }
          void qc.invalidateQueries({ queryKey: ["patient-allergies", res.patient.id] });
        })();
      }

      const pendingLink = f.abdmLink;
      if (pendingLink !== null) {
        void (async () => {
          const { abdmErrorText, linkAbha, linkShare } = await import("../../lib/abdm-api");
          try {
            if (pendingLink.kind === "abha") {
              await linkAbha(pendingLink.transactionId, { patientId: res.patient.id, acceptAbdmDemographics: pendingLink.accept });
            } else {
              await linkShare(pendingLink.shareId, { patientId: res.patient.id, acceptAbdmDemographics: pendingLink.accept });
            }
            setS((prev) => ({ ...prev, log: logged(prev.log, `ABHA verified by ABDM and linked to ${res.patient.uhid}`, "ok") }));
          } catch (e) {
            setS((prev) => ({ ...prev, log: logged(prev.log, `the ABHA could not be linked — ${abdmErrorText(e)}. It is on the record as the patient's own statement.`, "warn") }));
          }
        })();
      }
    } catch (e) {
      const candidates = duplicateCandidates(e);
      if (candidates !== null) {
        setS((prev) => ({
          ...prev, busy: null, duplicates: candidates,
          log: logged(prev.log, `${String(candidates.length)} close ${candidates.length === 1 ? "match" : "matches"} — registration held for your judgement`, "warn"),
        }));
        return;
      }
      setS((prev) => ({
        ...prev, busy: null, error: opdErrorMessage(e),
        log: logged(prev.log, `registration REFUSED — ${opdErrorMessage(e)}`, "err"),
      }));
    }
  }, [s.form, s.photo, patch, qc, seat]);

  /**
   * §FD-8 — the complaint, in the patient's own words, ranked SERVER-SIDE. The gateway credential
   * must never reach a bundle every user of the hospital can read, so there is no model call here;
   * `source` comes back saying whether a model or the keyword table answered, and the screen shows
   * it, because advice whose origin is hidden gets trusted too much.
   */
  const triageSeq = useRef(0);
  /*
    The found patient, mirrored so `runTriage` can read the age WITHOUT taking `s.person` as a
    dependency — that callback is rebuilt on every keystroke otherwise, and its debounce timer with
    it. The same ref-mirror `admin-users.tsx:230` uses, for the same reason.
  */
  const personRef = useRef(s.person);
  personRef.current = s.person;
  /*
    The enrolment form, mirrored for the same reason: a patient being registered has a name on the
    form and a guardian's name beside it, and a clerk types either into the complaint.
  */
  const formRef = useRef(s.form);
  formRef.current = s.form;
  /**
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   * FD-11 — THE DEBOUNCE, AND WITHOUT IT THE MODEL WAS EFFECTIVELY NEVER CONSULTED
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   *
   * This fired one LLM call PER KEYSTROKE. The sequence guard below made that look harmless — a
   * stale answer is discarded, so the screen was never wrong — and it is not harmless at all.
   * MEASURED against the live gateway, typing "seene mein dard aur saans phool rahi hai":
   *
   *     38 calls for one complaint · 36 answered from the KEYWORD TABLE, 2 from the model
   *     straight at the provider: 32 of 38 came back HTTP 429, `retry-after: 1`
   *
   * The daily quota was untouched (964 requests remaining) — it is a BURST limit. And because
   * `suggestDepartments` falls back to the keyword table on any failure, by design and correctly,
   * the whole thing failed silently: every request returned 200, the desk showed a department, and
   * the model the hospital is paying for was consulted for 5% of calls. The one answer the clerk
   * actually reads is the LAST one, which is the most likely of all to have been throttled — which
   * is why the screen said "ranked by the keyword table" while a single isolated call said "model".
   *
   * A typist's pause is the only honest trigger for an expensive call. 400 ms is longer than the
   * search box's 180 ms on purpose: that one costs a database index, this one costs a model.
   * `triageBusy` is still set on the KEYSTROKE, not on the send, so the desk says it is thinking
   * the moment you stop typing rather than a beat later.
   */
  /*
    The send itself, unchanged. The sequence guard STAYS and is not made redundant by the debounce:
    it covers a different race — two calls that were both sent, because a request already in flight
    when the next pause arrives can still answer after the newer one.
  */
  const sendTriage = useCallback((text: string, seq: number, ageYears: number | null, names: string[]) => {
    void triage(text, ageYears, names).then(
      (r) => {
        if (seq !== triageSeq.current) return; // a later keystroke already asked
        setS((prev) => ({
          ...prev,
          triageBusy: false,
          triage: { departmentIds: r.suggestions.map((x) => x.departmentId), source: r.source, redFlag: r.redFlag ?? null, ...(r.triageId === undefined ? {} : { triageId: r.triageId }) },
        }));
      },
      () => {
        if (seq !== triageSeq.current) return;
        patch({ triageBusy: false, triage: null });
      },
    );
  }, [patch]);

  const triageTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (triageTimer.current !== null) clearTimeout(triageTimer.current); }, []);
  const runTriage = useCallback((text: string) => {
    if (triageTimer.current !== null) clearTimeout(triageTimer.current);
    const seq = ++triageSeq.current;
    if (text.trim().length < 3) {
      patch({ triage: null, triageBusy: false });
      return;
    }
    patch({ triageBusy: true });
    /*
      THE AGE GOES WITH THE COMPLAINT. `red-flags.ts` gates chest pain on it, and the desk has it
      already — `s.person.dob` is the record the clerk just found. Read at SEND rather than captured
      when the timer was set, so a clerk who finds the patient mid-typing still gets the right rule.

      THE NAMES GO WITH IT TOO, for the opposite reason: not to be used but to be REMOVED. The server
      masks them out of the complaint before a model sees it (`modules/opd/triage.ts`), and it can
      only mask a name it has been told — the found record, the name on the enrolment form, and the
      guardian's, since the clerk types whichever one the family said.
    */
    triageTimer.current = setTimeout(() => {
      const form = formRef.current;
      const names = [personRef.current?.name ?? "", form.name, form.guardianName].filter((n) => n.trim() !== "");
      sendTriage(text, seq, ageYearsOf(personRef.current?.dob ?? null), names);
    }, TRIAGE_DEBOUNCE_MS);
  }, [patch, sendTriage]);


  /**
   * ═══ THE ASSIGNMENT — ONE TRANSACTION, AND THE LANE DECIDES WHETHER IT TAKES A POSITION ═══
   *
   * `POST /opd/walk-in` registers-or-attaches AND opens the visit in one transaction; before it
   * existed the counter sequenced several requests itself, which is how a patient ended up
   * registered with no visit. `join: "defer"` is the bill-first lane: the encounter opens, no
   * position is taken and no token is minted until the money is in.
   */
  const assign = useCallback(async (departmentId: string, doctorId: string | null) => {
    const person = s.person;
    if (person === null) return;
    const dq = queues.find((q) => q.departmentId === departmentId);
    const chosen = doctorId === null
      ? (dq === undefined ? null : firstFreeDoctor(dq))
      : (summaries.data?.items ?? []).find((x) => x.doctor.id === doctorId) ?? null;
    if (chosen === null) {
      patch({ error: "Nobody in that department is on today's board — pick another, or the supervisor can open a session." });
      return;
    }
    patch({ busy: "assign", error: null });
    try {
      const res = await walkIn({
        patient: { existingId: person.id },
        departmentId,
        doctorId: chosen.doctor.id,
        join: lane === "F3" ? "defer" : "queue",
        ...(s.attributionCode === "" ? {} : { attributionCode: s.attributionCode }),
        // The patient's words go WITH the visit, so the doctor does not ask again (2026-09-23).
        ...(s.complaint.trim() === "" ? {} : { deskComplaint: s.complaint.trim() }),
        ...(s.triage?.triageId === undefined ? {} : { triageId: s.triage.triageId }),
      }, newIdempotencyKey());
      const wait = waitMinutes(chosen);
      setS((prev) => ({
        ...prev,
        busy: null,
        stage: stageForSeat(seat, "bill"),
        visit: {
          encounterId: res.encounter.id,
          patientId: res.patientId,
          visitNo: res.encounter.visitNo,
          departmentId,
          departmentName: dq?.departmentName ?? departmentId,
          doctorId: chosen.doctor.id,
          doctorName: chosen.doctor.displayName,
          roomCode: chosen.roomCode,
          ahead: chosen.waitingCount,
          waitMinutes: wait,
          tokenNo: res.tokenNo,
          joining: false,
          joinError: null,
        },
        log: logged(
          logged(prev.log, `${chosen.doctor.displayName} assigned — ${String(chosen.waitingCount)} ahead, about ${String(wait)} min`),
          res.tokenNo === null
            ? "queued nothing yet: bill-first lane holds the position until the money is in"
            : lane === "F1"
              ? `token ${String(res.tokenNo)} printed, stamped UNPAID — the bill flips it`
              : `position ${String(res.tokenNo)} taken; slip held until the bill settles`,
          res.tokenNo === null ? "did" : "ok",
        ),
      }));
      void qc.invalidateQueries({ queryKey: ["d1", "summary"] });
      void qc.invalidateQueries({ queryKey: ["d1", "timeline", person.id] });
    } catch (e) {
      setS((prev) => ({
        ...prev, busy: null, error: opdErrorMessage(e),
        log: logged(prev.log, `assignment REFUSED — ${opdErrorMessage(e)}`, "err"),
      }));
    }
  }, [s.person, s.attributionCode, s.complaint, s.triage, queues, summaries.data, lane, patch, qc, seat]);

  /**
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   * FD-15 — CHANGING THE DOCTOR WITHOUT THROWING THE PATIENT AWAY
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   *
   * Owner, 2026-09-04: *"imagine the patient at the billing screen to change the doctor then the
   * user has no option rather he has to clear desk restart the process again."*
   *
   * `unassign` below has existed since Desk One was built and NO UI ever called it — the third
   * server-side-or-shared rail this lane has found built and unwired. It is also not enough on its
   * own: it clears the CLIENT's idea of the visit and leaves the encounter and its queue entry
   * alive, so the patient would still be holding a token for the doctor they just moved away from.
   *
   * So the seating is abandoned ON THE SERVER first. `abandonVisit` moves the encounter to
   * `abandoned`, cancels the live queue entry and appends `visit.abandoned` carrying the reason —
   * a change that happened, in the log, rather than a row nobody cleaned up.
   *
   * ═══ AND IT IS REFUSED ONCE THE MONEY HAS MOVED ═══
   *
   * An invoice already issued or settled against this encounter is not a desk correction any more:
   * unwinding it is a credit note, with its own permission and its own audit. The screen says so
   * instead of trying, because a half-undone bill is far worse than a clerk being told no.
   */
  const changeDoctor = useCallback(async (reason: string) => {
    const visit = s.visit;
    if (visit === null) return;
    /*
      FD-23 CLOSE REVIEW — `moneyTaken` IS THE WRONG QUESTION HERE, AND IT KILLED THE COMMON CASE.

      `moneyTaken` is `s.issued !== null || (quote.data !== undefined && bill.free)`. The second
      clause is there so the DOSSIER can stamp a free visit "collected" — there is nothing left to
      collect — and it is right for that. It is wrong for this guard: a ₹0 review visit has had no
      invoice issued and no money moved, so refusing the correction told the clerk to raise a credit
      note against a bill that does not exist, and left Esc-and-start-again as the only way out of a
      mis-seated follow-up. That is the dead end FD-15 was built to remove, on the most common OPD
      case there is.

      The reclassify control already learned this lesson (`corrections.test.tsx` — "a wrongly-free
      visit must be correctable too"); this guard had not. An ISSUED INVOICE is the thing that makes
      a doctor change a credit note rather than a desk correction, and `s.issued` is exactly that.
    */
    if (s.issued !== null) {
      patch({ error: "This bill has already been settled — changing the doctor now needs a credit note, not a desk correction." });
      return;
    }
    patch({ busy: "assign", error: null });
    try {
      const { abandonVisit } = await import("../../lib/opd-api");
      await abandonVisit(visit.encounterId, reason.trim() === "" ? "doctor changed at the desk" : reason.trim());
      setS((prev) => ({
        ...prev,
        busy: null,
        visit: null,
        issued: null,
        tender: null,
        armedTender: null,
        tenderRef: "",
        stage: stageForSeat(seat, "appointment"),
        log: logged(prev.log, `seating withdrawn — ${visit.doctorName}'s token cancelled on the board; pick again`, "warn"),
      }));
      void qc.invalidateQueries({ queryKey: ["d1", "summary"] });
      /* DESK-FIXES A — the abandoned visit must leave the "open today" list at once. */
      void qc.invalidateQueries({ queryKey: ["d1", "timeline"] });
    } catch (e) {
      setS((prev) => ({
        ...prev, busy: null, error: opdErrorMessage(e),
        log: logged(prev.log, `could not withdraw the seating — ${opdErrorMessage(e)}`, "err"),
      }));
    }
  }, [s.visit, s.issued, patch, qc, seat]);

  /**
   * Owner 2026-10-05 — "WRONG DEPARTMENT — MOVE PATIENT". One server act (`POST
   * /opd/visits/:id/move-department`) abandons the wrong visit and opens the right one; the desk then
   * holds the NEW visit exactly as `assign` would have, so the bill re-quotes in the new department
   * and the clerk never re-types the patient. Since the owner's four money rules (2026-10-05) a bill
   * no longer refuses it here: the money moves with the visit, and the server refuses only what the
   * Billing office must handle. `tenders` is the difference a higher fee costs, taken in the same act.
   */
  const moveDepartment = useCallback(async (departmentId: string, doctorId: string, reason: string, tenders?: WireMoveTender[]): Promise<string | null> => {
    const visit = s.visit;
    if (visit === null) return t("registrationCounter.move.refused");
    const dq = queues.find((q) => q.departmentId === departmentId);
    const chosen = (summaries.data?.items ?? []).find((x) => x.doctor.id === doctorId) ?? null;
    patch({ busy: "assign", error: null });
    try {
      const { moveVisitDepartment } = await import("../../lib/opd-api");
      const res = await moveVisitDepartment(visit.encounterId, { departmentId, doctorId, reason, ...(tenders === undefined ? {} : { tenders }) });
      const money = res.money;
      const moneyNote = money === undefined ? "" : [
        money.kind === "transfer" && money.newInvoiceNo !== null ? t("registrationCounter.move.money.doneTransfer", { bill: money.newInvoiceNo }) : null,
        money.collectedPaise > 0 ? t("registrationCounter.move.money.doneCollected", { amount: rs(money.collectedPaise) }) : null,
        money.advancePaise > 0 ? t("registrationCounter.move.money.doneCredit", { amount: rs(money.advancePaise) }) : null,
      ].filter((x): x is string => x !== null).map((x) => ` · ${x}`).join("");
      const deptName = dq?.departmentName ?? departments.data?.items.find((x) => x.id === departmentId)?.name ?? departmentId;
      const deptCode = departments.data?.items.find((x) => x.id === departmentId)?.code ?? null;
      setS((prev) => ({
        ...prev,
        busy: null,
        issued: null,
        tender: null,
        armedTender: null,
        tenderRef: "",
        visit: {
          ...(prev.visit ?? visit),
          encounterId: res.to.encounter.id,
          visitNo: res.to.encounter.visitNo,
          departmentId,
          departmentName: deptName,
          doctorId,
          doctorName: chosen?.doctor.displayName ?? doctorId,
          roomCode: chosen?.roomCode ?? null,
          ahead: chosen?.waitingCount ?? 0,
          waitMinutes: chosen === null ? 0 : waitMinutes(chosen),
          tokenNo: res.to.tokenNo,
          joining: false,
          joinError: null,
        },
        log: logged(prev.log, t("registrationCounter.move.done", {
          from: visit.departmentName, to: deptName,
          token: res.to.tokenNo === null ? "—" : tokenLabel(deptCode, res.to.tokenNo),
        }) + moneyNote, "ok"),
      }));
      await qc.invalidateQueries({ queryKey: ["d1", "quote"] });
      void qc.invalidateQueries({ queryKey: ["d1", "papers"] });
      void qc.invalidateQueries({ queryKey: ["d1", "summary"] });
      void qc.invalidateQueries({ queryKey: ["d1", "timeline"] });
      return null;
    } catch (e) {
      // The refusal is the PANEL's to show, beside the button the clerk pressed — not the page banner.
      setS((prev) => ({
        ...prev, busy: null,
        log: logged(prev.log, `${t("registrationCounter.move.refused")} — ${opdErrorMessage(e)}`, "err"),
      }));
      return opdErrorMessage(e);
    }
  }, [s.visit, patch, qc, queues, summaries.data, departments.data, t]);

  /**
   * FD-18 — THE BILLING OVERRIDE, AS A CORRECTION. Owner ruling 2026-09-04, choosing between three
   * designs: *"re-classify the visit, not the price"* and *"cashier alone, fully audited"*.
   *
   * The quote is keyed on the encounter, so invalidating it is what makes the new figure appear —
   * `feeServiceFor` re-reads `visitType` and a revisit reaches the free branch with no discount,
   * no category, and nothing to explain away in the discount reporting later.
   */
  const reclassify = useCallback(async (visitType: "new" | "revisit" | "renewal", reason: string) => {
    const visit = s.visit;
    if (visit === null) return;
    patch({ busy: "assign", error: null });
    try {
      const { reclassifyVisit } = await import("../../lib/opd-api");
      await reclassifyVisit(visit.encounterId, visitType, reason);
      await qc.invalidateQueries({ queryKey: ["d1", "quote"] });
      setS((prev) => ({
        ...prev, busy: null,
        log: logged(prev.log, `visit corrected to ${visitType} — ${reason}`, "ok"),
      }));
    } catch (e) {
      setS((prev) => ({
        ...prev, busy: null, error: opdErrorMessage(e),
        log: logged(prev.log, `correction REFUSED — ${opdErrorMessage(e)}`, "err"),
      }));
    }
  }, [s.visit, patch, qc]);

  const unassign = useCallback(() => {
    setS((prev) => ({
      ...prev, visit: null, issued: null, tender: null, stage: stageForSeat(seat, "appointment"),
      log: logged(prev.log, "assignment withdrawn at the desk — pick again", "warn"),
    }));
  }, [seat]);

  /**
   * ═══ DESK-FIXES A — BILL THE VISIT THAT IS ALREADY OPEN, NEVER A SECOND ONE ═══
   *
   * Puts today's open visit in hand exactly as `assign` would have left it, WITHOUT opening anything:
   * the encounter, its token and its fee are the server's already. The bill stage then quotes that
   * encounter and `settle` issues against it — the visit's own fee line, priced by the server — and
   * FD-27's duplicate guard (`alreadyBilled` on the quote, and the refusal behind it) keeps a fee
   * that is already on an invoice from being taken twice.
   *
   * Offered only once the quote has landed: the token and the money verdict come from it, and a
   * bill-first visit adopted with an unknown token would have the deferred join fire on a guess.
   */
  const adoptVisit = useCallback((encounterId: string) => {
    const found = openVisits.find((o) => o.visit.encounterId === encounterId);
    if (found === undefined || found.quote === null || s.person === null) return;
    const { visit: v, quote: q } = found;
    const summary = (summaries.data?.items ?? []).find((x) => x.doctor.id === v.doctorId) ?? null;
    setS((prev) => (prev.person === null ? prev : {
      ...prev,
      stage: stageForSeat(seat, "bill"),
      error: null, issued: null, tender: null, armedTender: null, tenderRef: "",
      visit: {
        encounterId: v.encounterId,
        patientId: q.patient?.id ?? prev.person.id,
        visitNo: v.visitNo,
        departmentId: v.departmentId ?? "",
        departmentName: v.departmentName ?? "—",
        doctorId: v.doctorId ?? "",
        doctorName: v.doctorName ?? "—",
        roomCode: summary?.roomCode ?? null,
        ahead: summary?.waitingCount ?? 0,
        waitMinutes: summary === null ? 0 : waitMinutes(summary),
        tokenNo: q.visit?.tokenNo ?? null,
        joining: false,
        joinError: null,
      },
      log: logged(
        prev.log,
        `today's visit ${v.visitNo} reopened — ${v.departmentName ?? "?"} · ${v.doctorName ?? "?"}${v.referral === null ? "" : " (referral)"}; billing what it already carries, no new visit`,
        "ok",
      ),
    }));
  }, [openVisits, s.person, summaries.data, seat]);

  /** A slot on a later day. It is held BESIDE today's session and never replaces it. */
  const holdFutureSlot = useCallback(async (
    doctorId: string, slot: WireSlot, departmentName: string, doctorName: string,
    tele: { mode?: "tele"; telePhone?: string; departmentId?: string } = {},
  ) => {
    const person = s.person;
    if (person === null) return;
    patch({ busy: "future", error: null });
    try {
      const { appointment } = await bookAppointment({
        patientId: person.id, doctorId, slotStart: slot.start, ...tele,
        ...(s.triage?.triageId === undefined ? {} : { triageId: s.triage.triageId }),
      });
      // The left lane's "upcoming" and the stage's "their bookings" share this key; without the
      // invalidate both answer from a 30 s cache and contradict the booking made a second ago.
      void qc.invalidateQueries({ queryKey: ["d1", "their-appointments", person.id] });
      setS((prev) => ({
        ...prev,
        busy: null,
        tab: "now",
        future: { appointmentId: appointment.id, doctorName, departmentName, slotStart: appointment.slotStart },
        log: logged(prev.log, `future slot held — ${doctorName}, ${new Date(appointment.slotStart).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}`, "ok"),
      }));
    } catch (e) {
      setS((prev) => ({
        ...prev, busy: null, error: opdErrorMessage(e),
        log: logged(prev.log, `slot REFUSED — ${opdErrorMessage(e)}`, "err"),
      }));
    }
  }, [s.person, s.triage, patch, qc]);

  const presentCoupon = useCallback((code: string) => {
    const clean = code.trim().toUpperCase();
    if (clean === "") return;
    setS((prev) => prev.coupons.includes(clean) ? prev : {
      ...prev,
      coupons: [...prev.coupons, clean],
      log: logged(prev.log, `coupon ${clean} presented — the bill is re-quoting with it`),
    });
  }, []);

  const presentSlip = useCallback((code: string) => {
    setS((prev) => ({
      ...prev,
      attributionCode: code.trim(),
      log: code.trim() === ""
        ? logged(prev.log, "partner slip cleared")
        : logged(prev.log, `partner slip ${code.trim()} presented — the bill is re-quoting with it`),
    }));
  }, []);

  /**
   * ═══ SETTLEMENT — AND THE FREE BRANCH IS NOT AN INVOICE ═══
   *
   * A review visit inside the doctor's window has NO fee service and no draft (`feeServiceFor`
   * returns null), so there is nothing to issue and nothing to collect: confirming it records the
   * money as done, which is what releases the token. Issuing a zero invoice instead would put a
   * document in the day book for a transaction that never happened.
   */
  const settle = useCallback(async (via: TenderMode | "free", ref?: string) => {
    const q = quote.data;
    const visit = s.visit;
    if (q === undefined || visit === null || s.issued !== null) return;
    /* DESK-FIXES A — a fee already on a live invoice is never tendered again (FD-27's guard, asked first). */
    if (q.alreadyBilled != null) {
      patch({ error: `This visit is already billed on ${q.alreadyBilled.invoiceNo} — nothing more to collect for its fee.` });
      return;
    }
    if (bill.free || q.draft === null) {
      setS((prev) => ({
        ...prev,
        stage: "done",
        tender: null,
        log: logged(prev.log, `₹0 confirmed — ${q.freeReason === null ? "nothing to collect on this visit" : `${q.freeReason.kind === "referral_window" ? "referral" : "review"} visit, free till ${q.freeReason.windowEndsOn}`}`, "ok"),
      }));
      return;
    }
    if (via === "free") return;
    patch({ busy: "settle", error: null });
    try {
      const result = await issueInvoice({
        draftId: newDraftId(),
        patientId: visit.patientId,
        encounterId: visit.encounterId,
        lines: invoiceLinesOf(q.draft),
        /*
          `refText` travels for every non-cash mode, and the server refuses without it
          (`invoices.ts:761`) because the settlement upload matches a bank row to this receipt by
          exactly this string (`recon.ts:159`). Cash carries none: there is nothing to reconcile it
          against but the drawer count.
        */
        receipt: {
          tenders: [{
            mode: via, amountPaise: bill.totalPaise,
            ...(via === "cash" ? {} : { refText: (ref ?? "").trim() }),
          }],
        },
        ...(s.coupons.length === 0 ? {} : { couponCodes: s.coupons }),
        ...(s.attributionCode === "" ? {} : { attributionCode: s.attributionCode }),
      }, newIdempotencyKey());
      setS((prev) => ({
        ...prev,
        busy: null,
        issued: result,
        tender: via,
        armedTender: null,
        tenderRef: "",
        stage: "done",
        takenPaise: prev.takenPaise + (via === "cash" ? bill.totalPaise : 0),
        log: logged(
          prev.log,
          `${result.invoiceNo} · ${rs(bill.totalPaise)} by ${via.toUpperCase()}${result.receiptNo === null ? "" : ` · receipt ${result.receiptNo}`}`,
          "ok",
        ),
      }));
      void qc.invalidateQueries({ queryKey: ["d1", "my-desk"] });
      void qc.invalidateQueries({ queryKey: ["d1", "cash-session"] });
    } catch (e) {
      /*
        RC-3 CLOSE F2(A) — a POST whose response is LOST after the server committed must not
        re-offer the tender keys: the retry carries a fresh idempotency key and issues a SECOND
        invoice. So a refusal re-reads the quote before the panel can come back, and if the fee is
        now covered the quote says so and the panel does not return.
      */
      const message = billingErrorMessage(e);
      setS((prev) => ({
        ...prev, busy: null, error: message,
        log: logged(prev.log, `settlement REFUSED — ${message}`, "err"),
      }));
      await quote.refetch();
    }
  }, [quote, s.visit, s.issued, s.coupons, s.attributionCode, bill.free, bill.totalPaise, patch, qc]);

  /** Demographics, amended at the counter and audit-logged with the prior value retained. */
  /**
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   * FD-15 — CORRECTING WHAT WAS TYPED, FROM WHEREVER THE MISTAKE IS NOTICED
   * ═══════════════════════════════════════════════════════════════════════════════════════════════
   *
   * Owner, 2026-09-04: *"in the registration page the user mistyped age of the patient which the
   * patient points out at the appointment screen or billing screen. Currently the user has to clear
   * desk and register again. this is not good for the operating system."*
   *
   * Exactly right, and it was worse than inconvenient: clearing the desk and registering again mints
   * a SECOND UHID for one person. The remedy for a typo was to create a duplicate patient — the one
   * thing the whole duplicate-warning apparatus exists to prevent.
   *
   * This took phone and address only. Age was unreachable, which is the field a patient is most
   * likely to correct out loud, because it is the one they hear read back to them.
   *
   * ═══ WHY A REASON IS ASKED FOR, AND ONLY SOMETIMES ═══
   *
   * `name`, `dob` and `administrativeGender` are Class I — the fields a re-rendered document
   * reprints — and the server REFUSES a Class I amendment with no `reasonClass` (22c-A T7). A phone
   * or address correction is Class II and owes no reason at all. So the overlay asks only when the
   * change actually needs it, rather than making a clerk justify fixing a digit in a mobile number.
   * `clerical_error` is the honest default for a counter typo and is what the picker opens on.
   */
  const amend = useCallback(async (body: {
    /* FD-23 close review — `null` REMOVES the number. `""` is not a value the server accepts. */
    phone?: string | null; addressLine?: string;
    name?: string; sex?: "male" | "female" | "other"; dob?: string; dobEstimated?: boolean;
    administrativeGender?: "male" | "female" | "other";
    reasonClass?: string;
  }) => {
    const person = s.person;
    if (person === null) return;
    patch({ busy: "amend", error: null });
    try {
      await api("PATCH", `/patients/${encodeURIComponent(person.id)}`, body);
      setS((prev) => ({
        ...prev,
        busy: null,
        overlay: null,
        /*
          The row is patched in place rather than re-fetched: the dossier is the patient session and
          a flicker back to the OLD age while a GET lands is the desk contradicting the clerk who
          just corrected it. Only what was actually sent is overwritten.
        */
        person: prev.person === null ? null : {
          ...prev.person,
          phone: body.phone ?? prev.person.phone,
          name: body.name ?? prev.person.name,
          gender: body.sex ?? prev.person.gender,
          dob: body.dob ?? prev.person.dob,
          hasAddress: body.addressLine === undefined ? prev.person.hasAddress : body.addressLine.trim() !== "",
        },
        log: logged(prev.log, `record amended by ${username ?? "this desk"} — audit-logged, prior values retained`, "ok"),
      }));
    } catch (e) {
      setS((prev) => ({
        ...prev, busy: null, error: opdErrorMessage(e),
        log: logged(prev.log, `amendment REFUSED — ${opdErrorMessage(e)}`, "err"),
      }));
    }
  }, [s.person, patch, username]);

  /** The supervisor's switch. Hospital-wide: one lane for every counter, not one per department. */
  const setLane = useCallback(async (next: Lane) => {
    patch({ busy: "flow", error: null });
    try {
      await putCounterFlow(flowOf(next));
      await qc.invalidateQueries({ queryKey: ["d1", "opd-config"] });
      setS((prev) => ({
        ...prev, busy: null, overlay: null,
        log: logged(prev.log, `supervisor set the counter lane: ${LANE_TEXT[next].long}`, "warn"),
      }));
    } catch (e) {
      setS((prev) => ({
        ...prev, busy: null, error: opdErrorMessage(e),
        log: logged(prev.log, `lane change REFUSED — ${opdErrorMessage(e)}`, "err"),
      }));
    }
  }, [patch, qc]);

  /**
   * The drawer is opened at `/billing/session`, which LEAVES this screen, and that is right rather
   * than a shortcut: opening a session means counting a physical float and typing the denominations,
   * which is a start-of-shift act and not something to do over a patient's shoulder mid-bill. The
   * desk session is lost by the navigation; the patient is not — they are still on file, and the
   * bill re-quotes from the encounter when the clerk comes back to it.
   */
  const openDrawer = useCallback(() => {
    void navigate({ to: "/billing/session" });
  }, [navigate]);

  const clearDesk = useCallback(() => {
    /*
      FD-26 — "nothing carries to the next person" has to mean the CARRIER too. Leaving the id in
      `sessionStorage` would have the next seat this clerk opens re-take a patient they just
      released, which is the wrong-patient shape this whole mechanism exists to avoid.
      `/counter` never writes the carrier, so releasing there is a no-op it already tolerates.
    */
    if (seat !== "counter") carrier?.release();
    setS((prev) => {
      /* Esc on an empty desk clears the find box: the "clear completely" act, a second Esc after a back. */
      if (prev.person === null && !prev.enrolling) return { ...prev, overlay: null, query: "", preview: null };
      /*
        #1208 D6 — BACK FROM A FILE THAT WAS ONLY OPENED restores the search it was opened from. "Only
        opened" is the test: no visit, no booking ahead and no invoice for this person, and not a
        person this desk just registered. Once anything was DONE for them, Esc is "next patient" and
        nothing carries — that was always this function's promise and it still is.
      */
      const onlyOpened = prev.person !== null && !prev.person.justRegistered
        && prev.visit === null && prev.future === null && prev.issued === null;
      return {
        ...emptySession(),
        query: onlyOpened ? prev.query : "",
        log: logged(prev.log, "desk cleared — nothing carries to the next person"),
        takenPaise: prev.takenPaise,
        drawer: prev.drawer,
      };
    });
  }, [seat, carrier]);

  const goto = useCallback((stage: Session["stage"]) => {
    /* FD-26 — a seat cannot be sent to a stage it does not have; `stageForSeat` lands it on `done`. */
    setS((prev) => (prev.person === null && stage !== "find"
      ? prev
      : { ...prev, stage: stageForSeat(seat, stage), overlay: null }));
  }, [seat]);

  /**
   * ═══ THE DOCK'S ASK BOX ANSWERS FROM THE LIVE BOARD, AND SAYS SO ═══
   *
   * There is deliberately no language model behind this. The hospital's triage gateway was measured
   * at 22–40 s synchronously (FD-8), which is not an answer a clerk with a queue can wait for, and
   * a browser-side key is out of the question. Every answer below is computed from data already on
   * this screen, which is why each one can name its own source — and an answer that cannot be
   * computed says so rather than improvising.
   */
  const ask = useCallback((question: string) => {
    const q = question.trim();
    if (q === "") return;
    const lo = q.toLowerCase();
    let answer: string;
    if (/(wait|line|queue|kam|bhid|lambi|kitna|kitne)/.test(lo)) {
      const best = shortestLine(queues);
      answer = best === null
        ? "Nobody has a session open on today's board, so nothing is being called anywhere in the building. The supervisor opens sessions."
        : `Shortest open line right now is ${best.departmentName}, about ${String(best.poolWaitMinutes)} minutes — ${String(best.waiting)} waiting for a doctor there${best.atVitals > 0 ? ` and ${String(best.atVitals)} still at the vitals bay` : ""}. Straight off the board, this minute.`;
    } else if (/(free|review|zero|₹0|paisa|charge|kyun)/.test(lo)) {
      const why = quote.data?.freeReason ?? null;
      answer = why !== null && why.kind === "referral_window"
        ? `This visit is free because ${why.doctorName ?? "a doctor here"} referred them to this department on ${why.seenOn}, and a referral is free here for 7 days — until ${why.windowEndsOn}. The hospital's rule decided that, not this screen, and nothing here can charge them.`
        : why !== null
        ? `This visit is free because it is a review inside ${why.doctorName ?? "the doctor"}'s own window — they were seen on ${why.seenOn} and it runs to ${why.windowEndsOn}. The hospital's rule decided that, not this screen, and nothing here can charge them.`
        : "A revisit inside the doctor's own review window bills nothing by itself: the fee comes back with no charge at all and names the window it fell inside. There is no button on this desk that can force it either way.";
    } else if (/(price|fee|discount|member|coupon|package|paisa|kitna)/.test(lo)) {
      answer = quote.data?.draft === null || quote.data === undefined
        ? "Seat them with a department first — the fee is priced against the visit. There is one consultation charge here, the same in every department; the tariff has no per-department fee."
        : `${rs(bill.totalPaise)} to collect. Cards, coupons and packages are applied by the pricing rules, not by this desk — the left column shows which one won and the reason it gave.`;
    } else if (/(token|slip|parchi|stamp|paid)/.test(lo)) {
      answer = `Today's lane is ${lane}. ${LANE_TEXT[lane].stage} The PAID stamp is worked out fresh every time it is drawn, so it is never stale on the board or on the slip.`;
    } else if (/(drawer|cash|session|float|golla)/.test(lo)) {
      answer = cash.data?.session === null || cash.data === undefined
        ? "No drawer is open on your login, so nothing can be collected — cash, UPI and card alike. Open one, count the float, and the tender keys come back."
        /* OWNER RULING 2026-09-28 — BLIND COUNT: float + cash taken is the expected cash, so the copilot never says what has come in. */
        : `Your drawer opened at ${new Date(cash.data.session.openedAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })} with ${rs(cash.data.session.openingFloatPaise)} in it. What it should hold now is shown after you submit your closing count.`;
    } else {
      answer = "I answer from what is on this desk right now: the queue board, the bill in the column, your drawer and today's counter lane. Try \"kis line mein kam wait hai\", \"why is this free\", \"what does the token do\".";
    }
    setS((prev) => ({ ...prev, answer, drawer: true, log: logged(prev.log, `you asked: ${q}`, "you") }));
  }, [queues, quote.data, bill.totalPaise, lane, cash.data]);

  /* ══════════ the day's own figures, from `/me/desk` ══════════ */
  const dayStats = useMemo(() => {
    const out: { label: string; value: string }[] = [];
    for (const card of day.data?.cards ?? []) {
      for (const stat of card.stats ?? []) {
        const label = DAY_STAT_LABELS[stat.key];
        if (label !== undefined && !out.some((o) => o.label === label)) out.push({ label, value: stat.value });
      }
    }
    /*
      The hall is the fourth of the artifact's four figures and it goes in FIRST-CLASS rather than
      last: `/me/desk` can return four of its own on a three-role login, and a `slice(0, 4)` that
      dropped this one left the panel silently missing the number the design names.
    */
    return [...out.slice(0, 3), { label: "waiting hall", value: String(waiting) }];
  }, [day.data, waiting]);

  /**
   * ══════════ KEYS — AND THE ARTIFACT'S TWO CHORDS ARE NOT THE ONES BOUND HERE ══════════
   *
   * The artifact draws `Ctrl K` for the command palette and `Ctrl N` for a new patient. **Neither is
   * bound**, and the reason is the owner's own later ruling plus a fact this codebase measured:
   *
   *   · *"no shortcut should overlap chrome browser or any browser internal shortcut keys"*
   *     (03-Sep). `Ctrl+K` focuses Chrome's omnibox in search mode; `Ctrl+N` opens a new WINDOW and
   *     is on the non-overridable list, so in an ordinary tab **the keydown never reaches the page
   *     at all** — `lib/keyboard.tsx` records exactly this, and `keyboard.test.tsx` carries a named
   *     anti-regrowth row so neither chord can come back by somebody re-reading an older doc.
   *
   * So the desk uses the function keys no browser claims, matching the app-wide map:
   *   F8  the command palette   (the artifact's `Ctrl K`)
   *   F4  a new walk-in         (the artifact's `Ctrl N`, and the app-wide new-patient key already)
   *   F2  the desk agent        (the artifact's own key, unchanged — it was already browser-safe)
   *   Q   every line in the building, and 1 / 2 / 3 the tender at the bill stage — both as drawn.
   *
   * Every keycap ON the screen shows what is actually bound. A keycap that lies is worse than none:
   * a clerk presses it, the browser eats it, and they learn the screen is broken.
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "F8") {
        e.preventDefault();
        setS((prev) => ({ ...prev, overlay: prev.overlay === "palette" ? null : "palette" }));
        return;
      }
      if (e.key === "Escape") {
        /*
          FD-27 — `papersFor` is cleared with the sheet. It names an encounter from the patient's
          HISTORY, so leaving it set would have the next open of the papers sheet — from the palette,
          for the visit in hand — silently show the previous patient's old visit instead. A stale
          identifier that outlives its screen is the wrong-patient shape, on a surface whose whole
          job is handing over documents with somebody's name on them.
        */
        setS((prev) => (prev.overlay !== null ? { ...prev, overlay: null, papersFor: null } : prev));
        if (s.overlay === null) clearDesk();
        return;
      }
      if (e.key === "F2") {
        e.preventDefault();
        document.getElementById("d1-ask")?.focus();
        return;
      }
      if (e.key === "F4") { e.preventDefault(); startEnrolment(); return; }
      const el = document.activeElement;
      const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      if (typing || s.overlay !== null) return;
      if (e.key.toLowerCase() === "q") {
        e.preventDefault();
        setS((prev) => ({ ...prev, overlay: prev.overlay === "queues" ? null : "queues" }));
        return;
      }
      /*
        1 / 2 / 3 settle. Guarded on the SAME predicates the buttons are disabled by, so a key can
        never do what its button refuses — including the cash-session precondition, which is why
        `cashBlocked` is repeated here rather than left to the server's refusal.
      */
      if (s.stage === "bill" && s.issued === null && !bill.free && bill.totalPaise > 0) {
        const mode: Record<string, TenderMode> = { "1": "cash", "2": "upi", "3": "card" };
        const picked = mode[e.key];
        if (picked === undefined) return;
        /*
          No drawer, no tender — ALL THREE, because `invoices.ts` requires the session for any
          receipt. Guarded on the same predicate the buttons are hidden by, so a key can never do
          what its button refuses.

          FD-23 CLOSE REVIEW — IT WAS NOT THE SAME PREDICATE, AND THE GAP WAS A CLOSING DRAWER.
          This read `cash.data?.session === null`, i.e. "no session at all". The buttons go dark on
          `cashSession !== null && !cashSession.open`, and `open` is `status === "open"` — so a
          session in `closing` (a paise mismatch at close, which is exactly when a cashier must NOT
          take more money) left the row dark on screen while `1` still settled in cash. The comment
          above was true of the buttons and false of the key. Both now ask the one question the
          server asks: is there an OPEN drawer?
        */
        if (cash.data === undefined || cash.data.session === null || cash.data.session.status !== "open") return;
        e.preventDefault();
        // Cash settles on the key. UPI and card ARM on it — the server needs a reference, and
        // sending a blank one would turn one keystroke into a refusal every single time.
        if (picked === "cash") { void settle("cash"); return; }
        setS((prev) => ({ ...prev, armedTender: picked, tenderRef: "" }));
        setTimeout(() => document.getElementById("d1-tender-ref")?.focus(), 0);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [s.overlay, s.stage, s.issued, bill.free, bill.totalPaise, cash.data, clearDesk, startEnrolment, settle]);

  /* The one-column desk (≤ 900px): it draws `.d1-body.phone` below and the find stage reads it (#1212). */
  const phone = useMedia("(max-width: 900px)");
  const desk: DeskApi = {
    s, patch, seat, lane, phone,
    departments: departments.data?.items ?? [],
    summaries: summaries.data?.items ?? [],
    queues,
    opdUnits: new Map((opdUnits.data ?? []).map((x) => [x.opdDepartmentId, x.units])),
    doctorLabel,
    quote: quote.data ?? null,
    bill,
    serviceDate,
    quoteError: quote.error === null ? null : billingErrorMessage(quote.error),
    recognition: recognition.data ?? null,
    cashSession: cash.data === undefined ? null : cash.data.session === null
      ? { open: false, floatPaise: 0 }
      : { open: cash.data.session.status === "open", floatPaise: cash.data.session.openingFloatPaise },
    dayStats,
    clerkName: username ?? "this desk",
    waiting,
    canSetFlow: can("opd.counter.flow.manage"),
    /* Summed from the server's own rows — this desk never re-derives an amount it was handed. */
    duesPaise: (dues.data?.items ?? []).reduce((sum, row) => sum + row.outstandingPaise, 0),
    duesCount: (dues.data?.items ?? []).filter((row) => row.outstandingPaise > 0).length,
    moneyTaken,
    openVisits, adoptVisit,
    note, hold, startEnrolment, enrol, runTriage, assign, unassign, holdFutureSlot, setPhoto, changeDoctor, moveDepartment, reclassify,
    presentCoupon, presentSlip, settle, amend, setLane, openDrawer, clearDesk, ask, goto,
  };

  const cashPill = desk.cashSession;
  /*
    ═══ OWNER 2026-10-04 — "Fix the Desk One issue on phone." ═══

    At 390px the desk kept the dossier rail beside the stage and both became unreadable. The house
    counter-screen rule (lab-screens-layout-rule) gives the wide breakpoints and the board drew no
    phone, so the narrow desk is DECIDED here, layout only — no act, read or refusal changes:

      · below 1100px the header's secondary items (the seats, the lane, the clock, ⌘ command) move
        into a Menu; the waiting count stays in the row because it is the way to every line;
      · at 900px and below the desk is one column. A counter is worked one patient at a time, so
        the patient in hand becomes a strip — name, age/sex, UHID, ₹ to collect — that opens the
        full record on a tap. The record stays mounted while folded, so nothing it holds is lost;
      · at 560px and below the drawer pill moves into the Menu too, and a dot on the Menu button
        still says open (green) or closed (gold) without opening it.

    jsdom has no `matchMedia`, so every suite renders the wide desk and its DOM is unchanged.
  */
  const compactHeader = useMedia("(max-width: 1099px)");
  const narrowPhone = useMedia("(max-width: 560px)");
  const [menuOpen, setMenuOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const inHandId = s.person?.id ?? null;
  /* A new patient in hand starts folded: the strip is what a phone shows first. */
  useEffect(() => { setRailOpen(false); }, [inHandId]);
  const showRail = s.person !== null || s.enrolling;

  const brandEl = (
    <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
      <div style={{ width: 10, height: 10, borderRadius: 2, background: "var(--green)", transform: "rotate(45deg)" }} />
      <span className="mo" style={{ fontSize: 12.5, fontWeight: 700, letterSpacing: ".08em" }}>DESK ONE</span>
    </div>
  );

  /*
    ═══ FD-26 — THE BREADCRUMB BECOMES THE SEATS' NAVIGATION, IN THE SAME 12.5px ROW ═══

    `/counter` keeps the sentence it has always had: one person does all three, so naming
    them is a description, not a menu. On a seat the same three words become the doors —
    same row, same position, same type scale — because a full-viewport screen has to say
    how you leave it, and the app nav is deliberately not rendered above a `.d1` mount.

    The patient in hand travels with the clerk (see `PatientInHand` below), so moving from
    the registration chair to the booking chair is a click and not a re-search.
  */
  const crumbEl = (
    seat === "counter" ? (
      <span style={{ fontSize: 12.5, color: "var(--dim)" }}>
        Registration · Appointment · Billing ·{" "}
        <strong style={{ color: "var(--ink)", fontWeight: 600 }}>{desk.clerkName}</strong>
      </span>
    ) : (
      <span style={{ fontSize: 12.5, color: "var(--dim)", display: "flex", alignItems: "center", gap: 6 }}>
        {SEATS.map((other, i) => (
          <Fragment key={other}>
            {i > 0 ? <span style={{ color: "var(--line)" }}>·</span> : null}
            <button
              data-testid={`seat-to-${other}`}
              className={other === seat ? "pill on" : "pill"}
              style={{ height: 21 }}
              aria-current={other === seat ? "page" : undefined}
              onClick={() => {
                if (other !== seat) void navigate({ to: SEAT_ROUTE[other] as "/counter" });
              }}
            >
              {SEAT_LABEL[other]}
            </button>
          </Fragment>
        ))}
        <span style={{ color: "var(--line)" }}>·</span>
        <strong style={{ color: "var(--ink)", fontWeight: 600 }}>{desk.clerkName}</strong>
      </span>
    )
  );

  /*
    THE DRAWER IS A LIVE PRECONDITION, WORN IN THE HEADER. `POST /receipts` refuses cash
    with no open session, so the pill is the reason the CASH key is dark at the bill stage.
  */
  const cashEl = (
    cashPill === null ? null : cashPill.open ? (
      <span className="pill on" style={{ height: 22 }} title="Cash may be taken">
        <span style={{ width: 5, height: 5, borderRadius: 99, background: "var(--green)" }} />
        cash session open · float <span className="mo">{rs(cashPill.floatPaise)}</span>
        {/* OWNER RULING 2026-09-28 — BLIND COUNT: no "+cash taken" beside the float — the two add up to the expected cash. */}
      </span>
    ) : (
      <span
        className="pill gd"
        style={{ height: 22 }}
        title="Every collection is recorded against a drawer — cash, UPI and card alike. Open one before billing."
      >
        no drawer open · nothing can be collected
      </span>
    )
  );

  const laneEl = (
    <button
      className="pill"
      style={{ height: 22 }}
      onClick={() => patch({ overlay: "flow" })}
      title={desk.canSetFlow ? "Counter lane — the supervisor's switch" : "Counter lane — set by the supervisor"}
    >
      <svg className="lock" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
        <rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" />
      </svg>
      <span>{LANE_TEXT[lane].short}</span>
    </button>
  );

  const clockEl = (
    <span className="mo" style={{ fontSize: 11.5, color: "var(--faint)" }}>
      {istDateLabel()} · {clock}
    </span>
  );

  const waitingEl = (
    <button
      className="pill gd"
      style={{ height: 24 }}
      data-testid="d1-list-toggle"
      aria-expanded={s.overlay === "queues"}
      onClick={() => patch({ overlay: s.overlay === "queues" ? null : "queues" })}
    >
      <span className="mo">{waiting}</span> waiting <span className="kb">Q</span>
    </button>
  );

  /*
    FD-11 — THE `design schema` BUTTON IS GONE FROM HERE, AND THE OVERLAY IS NOT.

    It sat in the clerk's top bar, permanently, beside the cash float, and opened a
    design-system reference sheet: hex codes, font names and the `F1 queue_first +
    token_first` pseudo-code. That is a document for whoever is BUILDING this screen, and
    a counter's chrome is the most expensive real estate in the application — everything
    in it is read a hundred times a day by somebody who did not choose to read it.

    `overlays.tsx` already registers it in the command palette (F8), which is exactly
    where a tool for the person building the screen belongs: reachable by anybody who
    knows to ask for it, invisible to everybody who does not. Nothing is deleted.
  */
  const commandEl = (
    <button className="pill" style={{ height: 24, borderColor: "var(--ink)" }} onClick={() => patch({ overlay: "palette" })}>
      <strong>⌘</strong> command <span className="kb">F8</span>
    </button>
  );

  return (
    <DeskProvider value={desk}>
      {/*
        FD-11 — THE SCRIPT REACHES THE STYLESHEET HERE, EXACTLY AS IT DOES ON THE SIGN-IN SCREEN.

        `.d1`'s type rules are Latin: the body face is IBM Plex Sans, which has NO Devanagari
        coverage at all, and `.tag` adds `text-transform: uppercase` (a no-op in a script with no
        case) and `letter-spacing: .14em` (which pulls matras off their consonants). FD-10 fixed all
        three under `.lg[data-lang="hi"]` for the sign-in screen and the desk never got the same
        treatment — recorded then as speculative, because Desk One carried no translated strings.

        It carries them now: the row that tells two same-name patients apart is this screen's first
        real `t()` output, and in Hindi it is Devanagari. A Devanagari string on a face that cannot
        draw it falls back per-character to whatever the machine happens to have, which is a
        different face on every terminal in the hospital.
      */}
      {/*
        FD-26 — `data-seat` is the mount's identity and one other thing reads it: `lib/keyboard.tsx`'s
        global F4, which must NOT navigate to `/counter` when a desk is already on screen. The
        `data-testid` stays `desk-one` on every seat, deliberately: ten suites and the Devanagari
        scope test key off it, and a seat IS Desk One.
      */}
      <div
        className="d1"
        data-lang={i18n.language.startsWith("hi") ? "hi" : "en"}
        data-seat={seat}
        data-testid="desk-one"
      >
        <div className="frame">
          {/* ══════════ header ══════════ */}
          {/*
            FD-11 — THE HEADER'S GEOMETRY MOVED TO CSS BECAUSE A MEDIA QUERY CANNOT REACH AN INLINE
            STYLE. Below 1220px this row used to push `command F8` clean off the right edge, and the
            desk offered no way back except a horizontal scroll nobody at a counter performs. It is
            a class now so `desk-one.css` can let it wrap.
          */}
          {compactHeader ? (
            <div className="top top-compact">
              {brandEl}
              {narrowPhone ? null : cashEl}
              <div style={{ flexGrow: 1 }} />
              {waitingEl}
              <div className="d1-menu-wrap">
                <button
                  className="pill d1-menu-btn"
                  data-testid="d1-menu-toggle"
                  aria-haspopup="true"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((v) => !v)}
                >
                  {narrowPhone && cashPill !== null ? (
                    <span
                      aria-hidden="true"
                      className="d1-dot"
                      style={{ background: cashPill.open ? "var(--green)" : "var(--gold)" }}
                    />
                  ) : null}
                  <span aria-hidden="true">☰</span> {t("registrationCounter.phone.menu")}
                </button>
                {menuOpen ? (
                  <>
                    <div className="d1-menu-scrim" onClick={() => setMenuOpen(false)} />
                    {/* Any act inside closes it: each item either navigates or opens its own sheet. */}
                    <div className="d1-menu box" data-testid="d1-menu" onClick={() => setMenuOpen(false)}>
                      {crumbEl}
                      {narrowPhone ? cashEl : null}
                      {laneEl}
                      {commandEl}
                      {clockEl}
                    </div>
                  </>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="top">
              {brandEl}
              <span style={{ color: "var(--line)" }}>/</span>
              {crumbEl}
              {cashEl}
              {laneEl}
              <div style={{ flexGrow: 1 }} />
              {clockEl}
              {waitingEl}
              {commandEl}
            </div>
          )}

          {/* ══════════ body: dossier + stage ══════════ */}
          <div className={phone ? "d1-body phone" : undefined} style={{ flexGrow: 1, minHeight: 0, display: "flex" }}>
            {!phone ? (
              <aside className="rail">
                <Dossier />
              </aside>
            ) : showRail ? (
              <aside className="rail rail-phone">
                <button
                  className="d1-strip"
                  data-testid="d1-strip"
                  aria-expanded={railOpen}
                  title={railOpen ? t("registrationCounter.phone.hidePatient") : t("registrationCounter.phone.showPatient")}
                  onClick={() => setRailOpen((v) => !v)}
                >
                  <span className="d1-strip-av" aria-hidden="true">
                    {s.person === null
                      ? (s.form.name.trim() === "" ? "—" : initialsOf(s.form.name))
                      : initialsOf(s.person.name)}
                  </span>
                  <span className="d1-strip-id">
                    <strong>
                      {s.person === null
                        ? (s.form.name === "" ? t("registrationCounter.phone.newWalkIn") : s.form.name)
                        : s.person.name}
                    </strong>
                    <span className="mo">
                      {s.person === null
                        ? t("registrationCounter.phone.noUhid")
                        : `${ageOf(s.person.dob) === "" ? "" : `${ageOf(s.person.dob)} `}${sexLetter(s.person.gender)} · ${s.person.uhid}`}
                    </span>
                  </span>
                  <span className="d1-strip-money" data-testid="d1-strip-collect">
                    <span>{desk.moneyTaken ? t("registrationCounter.phone.collected") : t("registrationCounter.phone.toCollect")}</span>
                    <strong className="mo" style={{ color: desk.moneyTaken ? "var(--green)" : undefined }}>{rs(bill.totalPaise)}</strong>
                  </span>
                  <span className="d1-strip-chev" aria-hidden="true">{railOpen ? "▴" : "▾"}</span>
                </button>
                <div className="rail-body" data-testid="d1-rail-body" hidden={!railOpen}>
                  <Dossier />
                </div>
              </aside>
            ) : null}
            <main style={{ flexGrow: 1, minWidth: 0, overflowY: "auto", padding: "24px 30px 30px" }}>
              {s.error === null ? null : (
                <div className="box" style={{
                  marginBottom: 16, padding: "11px 14px", borderColor: "var(--red-line)",
                  background: "var(--red-soft)", color: "var(--red)", fontSize: 12.5,
                  display: "flex", alignItems: "center", gap: 10,
                }}>
                  <strong>The server refused:</strong>
                  <span style={{ color: "var(--ink)" }}>{s.error}</span>
                  <button className="sec" style={{ height: 26, marginLeft: "auto" }} onClick={() => patch({ error: null })}>dismiss</button>
                </div>
              )}
              <Stage />
            </main>
          </div>

          {/* ══════════ the agent dock ══════════ */}
          <Dock onLogout={() => void logout()} />
        </div>
        <Overlays />
      </div>
    </DeskProvider>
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
