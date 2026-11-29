import { PHARMACY_RX_ISSUED_CONSUMER } from "./consumers";
import { PHARMACY_MESSAGES_CONSUMER } from "./messages";
import { PHARMACY_SHORT_BOOK_CONSUMER } from "./short-book-close";
import { pharmacyCopilotTools } from "./copilot-tools";
import { pharmacyAuthorisationsDeskProvider } from "./desk-provider";
import type { ModuleManifest } from "../../kernel/modules/manifest";

/**
 * PLAN 16c T1 — THE PHARMACY MODULE'S SEAM, and the `medication` order kind CLAIMED.
 *
 * ═══ `orderKinds` — THE RESERVATION TAKEN UP (kernel/orders/kinds.ts DD9) ═══
 *
 * `medication` was reserved for Plan 16 and claimed by nobody; its number series,
 * `pharmacy_dispense` (`P`), has sat in `EPISODE_SERIES` since Plan 14 T1. This declaration joins
 * the two. The order is placed AT THE COUNTER when a pharmacist claims the prescription (D1, the
 * 17a T4 shape): `placePermission` is therefore the counter's own, `requiresClinician` is true
 * because the prescriber is the responsible clinician, and `selfOrderable` is false because a
 * patient does not order their own Schedule H drug. `kernel/orders/parity.test.ts` pins the claimed
 * set and grew by one in this commit.
 *
 * ═══ THE MENU LANDED AT T5 WITH THE ROUTES — the `partnersManifest` rule ═══
 *
 * Each path matches `apps/web/src/router.tsx`'s own route exactly (`nav-parity` compares the two). The
 * `prescription.issued` subscription landed at T3 with its handler, the worker install and the
 * census in ONE commit, so no commit ever existed in which the worker could not boot.
 */
export const pharmacyManifest: ModuleManifest = {
  key: "pharmacy",
  title: "Pharmacy",
  menu: [
    /** PHASE PD — the pharmacy desk. PARITY P1 retired `/pharmacy/counter` into it (the path forwards here). */
    { label: "Pharmacy desk", path: "/pharmacy/desk", permission: "pharmacy.dispense.read" },
    { label: "Sale items", path: "/pharmacy/items", permission: "pharmacy.sale_items.manage" },
    { label: "Pharmacists", path: "/pharmacy/pharmacists", permission: "pharmacy.pharmacists.manage" },
    { label: "Reorder list", path: "/pharmacy/reorder", permission: "pharmacy.dispense.read" },
    /** PARITY P2 — the back office: needs-you-today, purchase orders the agent drafts, approval, send. */
    { label: "Pharmacy office", path: "/pharmacy/office", permission: "materials.po.raise" },
    /** PARITY P5 — the office's Reports side, reached on its own by the owner and the billing office, who buy nothing. */
    { label: "Pharmacy reports", path: "/pharmacy/office/reports", permission: "pharmacy.reports.read" },
    { label: "H1 register", path: "/pharmacy/registers/h1", permission: "pharmacy.register.read" },
    /** P12 — the leakage triangle: the billing supervisor's and the owner's read, not the counter's. */
    { label: "Pharmacy leakage", path: "/pharmacy/leakage", permission: "billing.reports.read" },
    /** P19 — the walk-in retail counter, and its Form 20/21 licence. */
    { label: "Walk-in sales", path: "/pharmacy/retail", permission: "pharmacy.retail.sell" },
    { label: "Retail licence", path: "/pharmacy/retail-licence", permission: "pharmacy.retail.manage" },
    /** P20 — paper dispenses entered after an outage. */
    { label: "Paper dispenses", path: "/pharmacy/downtime", permission: "pharmacy.downtime.enter" },
    /** Spec #1068 — the waiting-area TV. The kiosk role needs a door. */
    { label: "Pickup board", path: "/pharmacy/display", permission: "pharmacy.display.read" },
  ],
  permissions: [
    /** Claim a queued Rx at the counter, which places the `medication` order; verify, pick, bill. */
    "pharmacy.dispense.place",
    "pharmacy.dispense.read",
    /** D7 — hand over a dispense carrying a Schedule H/H1 line. A registered pharmacist's, and nobody else's. */
    "pharmacy.dispense.scheduled",
    /** D3 — bridge a drug item to its tariff service. */
    "pharmacy.sale_items.manage",
    // OWNER 2026-10-02 — setting an item's standing discount to the patient (0 to 25%): the in-charge's, not the counter's.
    "pharmacy.sale_items.discount",
    /**
     * #1069 — approve, correct, reject or replace a NEW drug item before it is sold, dispensed or ordered, and read the
     * items view's data-quality counts. The pharmacy in-charge and the materials head; never the person who asked.
     */
    "pharmacy.items.approve",
    /**
     * P2 — file and end a pharmacist's state council registration (Pharmacy Act 1948 §42). Never
     * one's own: the act refuses `self_registration` whatever this grant says.
     */
    "pharmacy.pharmacists.manage",
    /**
     * P9 — read the Schedule H1 register (Drugs and Cosmetics Rules 1945 r.65(3A)): patients by name,
     * and what they were given. The pharmacist's, not the aide's.
     */
    "pharmacy.register.read",
    /**
     * P17 — the same register with a sealed patient's real name and address: the copy an inspector
     * is handed. The pharmacist in charge, the medical superintendent and the owner.
     */
    "pharmacy.register.read_sealed",
    /**
     * P19 — sell to a walk-in customer at `PHARM-RETAIL`: register them, take the money, hand the
     * medicine over. A Schedule H/H1 line also needs `pharmacy.dispense.scheduled`.
     */
    "pharmacy.retail.sell",
    /** P19 — record the retail store's Form 20/21 licence. The owner, the MS and the pharmacist in charge. */
    "pharmacy.retail.manage",
    /** P20 — enter a dispense written on a downtime kit's sheet while the screens were dark. */
    "pharmacy.downtime.enter",
    /**
     * PARITY P5 — the office's reports: the sales and purchase registers, stock valuation, non-moving
     * stock, the HSN summary, GSTR-2B against the books, and the activity view. Read-only. The owner,
     * the materials head, the pharmacist in charge and the billing office — not the counter.
     */
    "pharmacy.reports.read",
    /**
     * PARITY P5 — cost and margin: the margin report, and the profit columns of the sales register.
     * The owner, the materials head and the pharmacist in charge; never the counter (Healthray's live
     * profit on the sale screen is deliberately not copied).
     */
    "pharmacy.reports.margin",
    /**
     * PARITY P5 — the TallyPrime export (owner ruling 2026-09-25) and the ledger names it uses: every
     * pharmacy voucher of a period, recorded. The owner and the billing office.
     */
    "pharmacy.tally.export",
    /**
     * PHARMACY P6 — hold a key of the controlled-drug cabinet (NDPS narcotic and psychotropic, Schedule X):
     * hand a controlled line over, post a receipt into the cabinet, dispatch or destroy from it, count it
     * daily. Every such act also needs a witness (below), never the same person.
     */
    "pharmacy.ndps.custody",
    /** PHARMACY P6 — witness a movement at the cabinet, by username and PIN at the holder's terminal. */
    "pharmacy.ndps.witness",
    /**
     * PHARMACY P6 — record the controlled-drug licences (RMI recognition, Form 3G; the Schedule X retail
     * licence, Form 20F) and the doctors trained to prescribe an essential narcotic drug (NDPS Rules r.2(ib)).
     */
    "pharmacy.licences.manage",
    /**
     * PHARMACY P6 (patient messages) — record, at the desk and after asking, what the patient of a ticket in
     * hand says about being messaged: refill reminders on or off (the opt-in), stop or resume all messages,
     * the channel and the language. The pharmacist's and the in-charge's.
     */
    "pharmacy.messages.consent",
    /**
     * PHARMACY P6 — the office's Messages side: the provider's ids for the pharmacy's two templates (the DLT
     * content-template id, the approved WhatsApp name), the pharmacy's phone for reminders, and what was
     * sent. The pharmacist in charge and the owner, who contracts the provider.
     */
    "pharmacy.messages.manage",
    /**
     * STAGE D1 — report a suspected adverse drug reaction (the PvPI form): the report, and one allergy per
     * suspected medicine written in the same transaction. The pharmacist, the in-charge and a doctor.
     */
    "pharmacy.adr.record",
    /**
     * STAGE D1 — act on a report: WHO-UMC causality, sent to PvPI, closed. The pharmacist in charge and the
     * medical superintendent.
     */
    "pharmacy.adr.manage",
    /**
     * STAGE D2 — record a medication error or near miss (NCC MERP A–I). The pharmacist, the aide, the
     * in-charge and a doctor: the log is blame-free, so whoever sees it records it.
     */
    "pharmacy.incidents.record",
    /**
     * STAGE D2 — review an incident (root cause, action taken) and close it; the only grant that is told the
     * reporter's name. The pharmacist in charge and the medical superintendent.
     */
    "pharmacy.incidents.review",
    /**
     * STAGE D3 — read a fridge's thermometer into the cold-chain log (current, min, max). An out-of-range reading
     * opens an excursion that holds the store's cold batches. The pharmacist, the aide and the storekeeper.
     */
    "pharmacy.coldchain.record",
    /**
     * STAGE D3 — add and edit fridges, and close an excursion: release each held batch with its reason, or write
     * it off. The pharmacist in charge and the materials head.
     */
    "pharmacy.coldchain.manage",
    /**
     * STAGE D5 — the antimicrobial steward's grant: read a restricted-antimicrobial request's prescription line and
     * prescriber beside the /approvals card. The decision itself is the approvals kernel's, routed to the
     * `antimicrobial_steward` role. Held by that role alone.
     */
    "pharmacy.antimicrobial.approve",
    /**
     * STAGE D4 — check an emergency tray (daily seal, monthly full, after use), restock a deficient one from PHARM-OPD
     * (the pharmacy's own keepers) and receive a restock (the tray's keepers). The pharmacy's three roles and the
     * nurses and technicians who keep the OT, recovery, radiology and day-care trays.
     */
    "pharmacy.trays.check",
    /** STAGE D4 — set up an emergency tray, name its keepers and keep its list (item, par, expiry margin). The in-charge. */
    "pharmacy.trays.manage",
    /**
     * #777 (owner 2026-10-13) — the pharmacy tab of Hospital numbers (`GET /pharmacy/metrics`): bills, sales,
     * returns, prescriptions dispensed, top items and goods received, aggregate only. Margin there still needs
     * `pharmacy.reports.margin`. Held by `owner`, `admin` and `pharmacy_incharge`; any role may be granted it.
     */
    "pharmacy.metrics.read",
    /**
     * #1065 (ruling 0097) — the office's Exceptions page (`GET /pharmacy/office/reports/exceptions`): a day's
     * refunds, approved discounts above 10%, stock adjustments, write-offs, MRP revisions, leakage, cash short or
     * over, purchases above the reference, supplier credits below our debit note and paper sales entered late,
     * biggest first; and the 08:00 IST phone notification of yesterday's. The owner alone.
     */
    "pharmacy.exceptions.view",
    /**
     * Spec #1070 — correct a posted bill's non-money details without cancelling it (`POST /pharmacy/bills/:invoiceId/
     * corrections`): an outside prescriber, the collector, a printed remark, the phone of the bill's message. Within
     * 30 days, always with a reason. A prescriber on a Schedule H/H1 bill needs the in-charge, who did not sell it.
     * Held by `pharmacy` and `pharmacy_incharge`.
     */
    "pharmacy.bills.correct",
    /**
     * Spec #1068 — the waiting-area pickup board (`GET /pharmacy/display`): tokens being prepared and ready, no name,
     * medicine or amount. Held by the kiosk `display` role alone, beside `opd.display.read`.
     */
    "pharmacy.display.read",
  ],
  /** T3 — D10: the Rx is at the counter before the patient is. Handler, worker install and census landed in the same commit. */
  subscriptions: [
    { event: "prescription.issued", consumer: PHARMACY_RX_ISSUED_CONSUMER },
    /** PHARMACY P6 (patient messages) — the bill's message, once per invoice, from either counter. */
    { event: "dispense.handed_over", consumer: PHARMACY_MESSAGES_CONSUMER },
    { event: "retail.sold", consumer: PHARMACY_MESSAGES_CONSUMER },
    // Spec #1067 — the short book closed by the purchase itself: on order, received, open again.
    { event: "purchase_order.sent", consumer: PHARMACY_SHORT_BOOK_CONSUMER },
    { event: "purchase_order.cancelled", consumer: PHARMACY_SHORT_BOOK_CONSUMER },
    { event: "grn.received", consumer: PHARMACY_SHORT_BOOK_CONSUMER },
    { event: "supplier_return.dispatched", consumer: PHARMACY_SHORT_BOOK_CONSUMER },
  ],
  orderKinds: [
    {
      kind: "medication",
      seriesKey: "pharmacy_dispense",
      placePermission: "pharmacy.dispense.place",
      requiresClinician: true,
      requiresIndication: false,
      selfOrderable: false,
    },
  ],
  /** PD-7 C8 — the desk's F2: stock by name, and paid-not-collected; parity P1 — the short-book DRAFT (`copilot-tools.ts`). */
  copilotTools: pharmacyCopilotTools,
  /** PD-9 — a prescriber's own desk shows the requests waiting on them. */
  desk: [pharmacyAuthorisationsDeskProvider],
};
