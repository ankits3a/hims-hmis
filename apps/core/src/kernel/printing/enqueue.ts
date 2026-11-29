import { newId } from "@hmis/contracts";
import { printJobs } from "../db/schema";
import type { Tx } from "../db/client";

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * FD-24 T1 — THE PRINT OUTBOX'S ONLY WRITER
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * Everything that would ever put paper in a patient's hand comes through here — the counter's token
 * slip, the cashier's receipt, the prescription sheet, the vitals bay's slip. One writer, because
 * the three refusals below would otherwise have to be right in four call sites.
 *
 * IT TAKES A `Tx`, NOT A `Db`, DELIBERATELY, and this is the whole reason the counter can trust it:
 * the enqueue rides the caller's transaction. A visit that rolls back leaves no slip queued, and a
 * slip that is queued is queued against a visit that exists. The alternative — printing from a
 * callback after the commit — is how you hand a patient a token for a visit that was never opened.
 *
 * AND IT IS ONE INSERT. Owner ruling R7 makes a print failure advisory, but that ruling is about
 * what happens LATER, at the printer. This function is on the counter's critical path, inside the
 * clerk's transaction, so it does no I/O beyond the insert, resolves nothing, and renders nothing.
 * Rendering happens when the relay claims the row.
 */

/**
 * The documents the renderer knows. A new one is a code change plus a template — never a migration.
 *
 * ═══ TWO OF THESE FOUR ARE DECLARED AND NOT YET PRODUCED, AND SAYING SO HERE IS THE POINT ═══
 *
 * A declared kind is a contract with three parts: a producer that enqueues it, a renderer that
 * draws it, and a destination that prints it. Two of these have only the last two, and a reader who
 * assumes otherwise wires a printer for paper that will never come.
 *
 * · `opd_payment_receipt` — HAS a renderer and a destination, and ZERO enqueue call sites. FD-24
 *   declared the kind ahead of its producer; the plan assigns it to BILLING's settle path, so it is
 *   DEFERRED rather than broken. It is the receipt the artboard's "prints the receipt and stamps
 *   the token PAID" needs, and until billing queues one that sentence is unserved.
 *
 * · `vitals_slip` — HAS a destination (`vitals_thermal`, and `tools/print-relay/README.md` tells an
 *   operator to configure a real CUPS queue for it) and its renderer DELIBERATELY RETURNS NULL,
 *   pinned by `render.test.ts`. Owner ruling R3 created the document; it has no artboard yet, and
 *   `render.ts` refuses rather than inventing a layout for a slip nobody designed. So a relay
 *   operator is currently asked to wire a printer for a document the system cannot queue OR draw.
 *   That is the honest state and it is written here rather than discovered at the printer.
 *
 * FD-24's own PR title said "the three documents". Three is the number that WORK; four is the
 * number declared. A reader counting the union would have got it wrong, which is what this comment
 * is for.
 */
export type PrintDocument =
  | "opd_token_slip"
  /** Renderer + destination, NO producer — deferred to billing's settle path. See the header. */
  | "opd_payment_receipt"
  | "opd_prescription"
  /** Destination only; the renderer returns null pending owner ruling R3's artboard. See the header. */
  | "vitals_slip"
  /**
   * PHARMACY P1 (parity plan 2026-09-24) — the desk's paper after a hand-over: the bill (merged
   * loose-MRP rows and the GST summary, as the counter shows them) and one label per medicine.
   * Producer `modules/pharmacy/print.ts`; renderer registered by the pharmacy module
   * (`registerDocumentRenderer`), so the kernel does not import the module that owns the rows.
   */
  | "pharmacy_bill"
  | "pharmacy_labels"
  /**
   * Board "Ophthal" — "GLASSES PRESCRIPTION · ITS OWN PRINT": the spectacle prescription the
   * patient carries to an optician. Producer and renderer both in `modules/opd/glasses-print.ts`
   * (the renderer registered by the OPD module), so the kernel never reads `opd_section_records`.
   */
  | "opd_glasses_rx"
  /**
   * GAP A6 (pharmacy gap closure) — the 50 × 25 mm stickers: a rack label for the shelf edge and a
   * strip label for a loose strip. Producer and renderer both in `modules/pharmacy/labels.ts` (the
   * renderer registered by the pharmacy module). A job's params are a store and item/batch ids.
   */
  | "pharmacy_rack_label"
  | "pharmacy_strip_label"
  /**
   * 20-U U8 — the roster's duty-evidence sheet (RU-3): per person per day, the rostered duty and
   * what the records show. A4, letterhead, QR. Producer and renderer both in
   * `modules/roster/evidence-print.ts` (the renderer registered by the roster module). A job's
   * params are user ids, two IST days and the instant it was asked — no name, no duty.
   */
  | "roster_duty_evidence"
  /**
   * 20-U infra (owner 2026-10-04, board "When the screens are dark") — the who-is-on board, A4
   * landscape, printed at 20:00 and 08:00 IST. Producer and renderer both in
   * `modules/roster/board-print.ts` (renderer registered by the roster module); params are the
   * `roster_board_prints` row id, whose stored sheet is what prints.
   */
  | "roster_board"
  /** Decision 0047 — the test page an administrator sends to one counter's print program. Renderer in `computers.controller.ts`. */
  | "print_test_page"
  /**
   * #655 (board "Billing back office": "Print the voucher and take a signature") — the refund voucher
   * the payee signs when the money leaves. Producer `payRefundVoucher` and renderer both in
   * `modules/billing` (`refund-print.ts`, registered by the billing module). Params: the voucher id.
   */
  | "billing_refund_voucher"
  /**
   * STORES S2b (#1112, spec "To pick": Issue prints the voucher and label) — the issue voucher with the label QR
   * the porter scans (the ticket number only). Producer `issueTicket` and renderer both in `modules/stores`
   * (`voucher.ts`, registered by the Stores module). Params: the indent id.
   */
  | "stores_issue_voucher"
  /**
   * STORES S2c (#1119, decision 6) — the gate pass with its QR (the pass number only), returnable or not. Producer
   * `raiseGatePass` and renderer both in `modules/stores` (`gate-pass-print.ts`). Params: the pass id.
   */
  | "stores_gate_pass"
  /**
   * STORES S4a (#1114, decision 3) — the unit label: its QR carries the tag number only, the last four printed large.
   * Producers `tagUnits`, `retag`, `openUnit`; renderer `modules/stores/asset-label.ts`. Params: the unit id.
   */
  | "stores_asset_label"
  /**
   * STORES S5b (#1115, decision 6) — the RFQ for one supplier (items, quantities, delivery place and date, reply-by,
   * "quote before GST, GST apart, freight apart"), queued once per invitee by `sendRfq`, the buyer's tap. HMIS mails
   * nothing: the buyer prints it or attaches it from the hospital's purchase mailbox. Renderer `modules/stores/rfq-print.ts`.
   * Params: the RFQ id and the supplier id.
   */
  | "stores_rfq"
  /**
   * E1.7 BIO-MEDICAL WASTE (issue #724) — the 75 × 50 mm sticker on every waste bag: category, place, date and time,
   * weight line and the bag's bar code (BMW Rules 2016, Schedule IV label). Producer and renderer both in
   * `modules/bmw/label.ts` (the renderer registered by the bmw module); params are the bag id only.
   */
  | "bmw_bag_label";

/**
 * LOGICAL destinations, never CUPS queue names.
 *
 * The server has never seen this hospital's printers and must not pretend to. The relay owns the
 * mapping to whatever the queue is actually called, which is what lets a printer be replaced,
 * renamed or moved between desks without a deploy, a migration or a code change here.
 */
export type PrintDestination =
  | "front_desk_thermal"
  | "front_desk_a4"
  | "vitals_thermal"
  /** PHARMACY P1 — the pharmacy counter's 80 mm roll (72 mm printable), bill and labels alike. */
  | "pharmacy_thermal"
  /** GAP A6 — the pharmacy's barcode label printer, a 50 × 25 mm sticker roll (not the 72 mm bill roll). */
  | "pharmacy_label"
  /**
   * 20-U U8 — the A4 laser in the medical superintendent's office. Not the front desk's: the
   * duty-evidence sheet is a staff document a head of department signs, not a patient's paper, and
   * it must not come off the printer a queue of patients stands at.
   */
  | "office_a4"
  /**
   * 20-U infra — the A4 printer the duty board goes to (casualty / the duty manager's office). One
   * logical destination today: per-ward printers have no master data yet, and the relay owns which
   * physical queue(s) this maps to. A relay must be GRANTED it (`set-agent-print-destinations`).
   */
  | "duty_board_a4"
  /** STORES S2b (#1112) — the central store's own A4 printer at the issue counter (the voucher and its label). */
  | "stores_a4"
  /**
   * E1.7 BIO-MEDICAL WASTE — the waste-bag label printer (75 × 50 mm roll). One logical destination today, as for
   * the duty board: per-ward label printers have no master data yet, and the relay owns which queue it maps to.
   */
  | "bmw_label";

/**
 * WHERE EACH DOCUMENT GOES, from the owner's rulings and `PrinterChoice.dc.html`.
 *
 * It is a table rather than a caller argument because the pairing is a property of the DOCUMENT,
 * not of the screen asking. A caller that could choose would eventually send an A4 prescription to
 * a 72 mm roll, and the failure would be a jammed printer at a counter with a queue behind it.
 *
 * R2 put the prescription on the FRONT DESK's A4 laser rather than the vitals desk's — the patient
 * carries it into the consultation room, which is what `Main.dc.html` means by "1 slip · 1 × A4".
 */
export const DESTINATION_OF: Record<PrintDocument, PrintDestination> = {
  opd_token_slip: "front_desk_thermal",
  opd_payment_receipt: "front_desk_thermal",
  opd_prescription: "front_desk_a4",
  vitals_slip: "vitals_thermal",
  pharmacy_bill: "pharmacy_thermal",
  pharmacy_labels: "pharmacy_thermal",
  // The same A4 laser as the prescription sheet: the patient collects both papers at the one desk.
  opd_glasses_rx: "front_desk_a4",
  pharmacy_rack_label: "pharmacy_label",
  pharmacy_strip_label: "pharmacy_label",
  roster_duty_evidence: "office_a4",
  roster_board: "duty_board_a4",
  // Born A4 like the prescription sheet, then sent to the one computer it tests (`sendJobToComputer`).
  print_test_page: "front_desk_a4",
  // #655 — the cash counter's A4 laser, where the payee stands and signs. DECIDED: not `office_a4`, the
  // superintendent's printer — a patient's paper does not come off a staff office's printer.
  billing_refund_voucher: "front_desk_a4",
  // STORES S2b — the store's counter, where the keeper issues and the porter collects. Not a patient's paper.
  stores_issue_voucher: "stores_a4",
  // STORES S2c — the same store counter: the keeper raises the pass and hands it to whoever carries the goods out.
  stores_gate_pass: "stores_a4",
  // STORES S4a — the same store counter, where the keeper tags what came in on the GRN. DECIDED: no label printer of
  // its own until the store has one; the relay maps `stores_a4` to whichever printer the store's labels come off.
  stores_asset_label: "stores_a4",
  // STORES S5b — DECIDED: the store's A4 (the purchase office sits with the central store); the relay maps it.
  stores_rfq: "stores_a4",
  // E1.7 — a waste bag's sticker never goes to a patient-facing desk's printer.
  bmw_bag_label: "bmw_label",
};

/**
 * WASA M-10 — every destination a job can carry, as a value: what an agent's print grant
 * (`agents.print_destinations`) is validated against. DERIVED from `DESTINATION_OF` rather than
 * listed, because a destination no document maps to can never hold a job, so granting it would
 * mean nothing — and a list kept beside the table is a list that drifts from it.
 */
export const PRINT_DESTINATIONS: readonly PrintDestination[] = Object.freeze(
  [...new Set(Object.values(DESTINATION_OF))].sort(),
);

export type EnqueuePrintInput = {
  document: PrintDocument;
  /**
   * IDENTIFIERS ONLY — the renderer resolves names, ages and amounts at render time. A queue row is
   * not a second copy of the patient record to keep in step, and a reprint after a name correction
   * should hand over the CORRECTED name rather than faithfully reproducing a typo.
   */
  params: Record<string, unknown>;
  /**
   * The at-least-once guard. A clerk hitting the button twice, or a producer redelivering, inserts
   * ONE row. Build it from what makes the document unique — `token:<encounterId>`, not a timestamp
   * or a ULID, or it dedupes nothing.
   */
  dedupeKey: string;
  patientId?: string | null;
  encounterId?: string | null;
  requestedBy?: string | null;
};

/**
 * Enqueues one print job, or nothing.
 *
 * Returns the row's id, or `null` when the dedupe key was already present — which is a SUCCESS and
 * not an error: it means the paper is already coming. Callers that treat `null` as a failure will
 * tell a clerk the slip did not print when it did.
 */
export async function enqueuePrintJob(tx: Tx, input: EnqueuePrintInput): Promise<string | null> {
  if (input.dedupeKey.trim() === "") {
    // A blank key would be UNIQUE against itself exactly once and then swallow every later job in
    // the hospital. Louder to refuse than to discover on a quiet afternoon that nothing prints.
    throw new Error("enqueuePrintJob: dedupeKey must not be blank");
  }
  const destination = DESTINATION_OF[input.document];
  if (destination === undefined) {
    throw new Error(`enqueuePrintJob: no destination for document ${input.document}`);
  }
  const id = newId();
  const inserted = await tx
    .insert(printJobs)
    .values({
      id,
      document: input.document,
      destination,
      params: input.params,
      dedupeKey: input.dedupeKey,
      patientId: input.patientId ?? null,
      encounterId: input.encounterId ?? null,
      requestedBy: input.requestedBy ?? null,
    })
    .onConflictDoNothing({ target: printJobs.dedupeKey })
    .returning({ id: printJobs.id });
  return inserted[0]?.id ?? null;
}
