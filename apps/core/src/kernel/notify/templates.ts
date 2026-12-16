import type { NotifyChannel } from "./adapters";
// The notification template registry (Plan 10, D8). Versioned, typed, code — not data — because
// the enforcement IS the type: `render: Record<"hi" | "en", ...>` means a template missing a
// language does not compile. The starter catalog carries only the five templates with LIVE
// producers today (T5's consumer). Copy is short, factual, bilingual, and params-interpolated —
// no doctor-name or patient-name lookups (GC12: this module imports no module's tables, only
// `@hmis/contracts`) and no patient identity in the staff/owner bodies at all (GC5, N10's class).
// The hospital's own name is not yet chosen (roadmap item #5 — see apps/web/src/locales/*.json),
// so the copy below refers to "the hospital" / "अस्पताल" generically rather than inventing one.

export type NotificationTemplate = {
  key: string; // grammar: snake_case, audience-prefixed
  version: number; // bumped on any render change
  class: "transactional" | "promotional";
  audience: "patient" | "staff" | "owner";
  urgency: "routine" | "urgent";
  channels?: NotifyChannel[]; // default ["whatsapp", "sms"] — a staff template narrows to ["web_push"]
  waApprovalStatus: "not_submitted" | "pending" | "approved" | "rejected"; // data for §19, later
  expiresAt(params: Record<string, unknown>, occurredAt: Date): Date; // D5 — anchored on MEANING, never elapsed time
  render: Record<"hi" | "en", (params: Record<string, unknown>) => string>; // both, or no compile
  /**
   * PHARMACY P6 (patient messages) — the PURPOSE a patient must have opted IN to before this template
   * may be enqueued or sent (`patient_message_preferences`). Absent = transactional, sent unless the
   * patient opted out of everything. `enqueueNotification` refuses without the opt-in and the pump
   * suppresses a row whose opt-in was withdrawn after it was queued.
   */
  requiresOptIn?: "refill_reminders";
  /**
   * PHARMACY P6 — the template's variables IN ORDER, for a provider that fills a registered template
   * rather than sending our text: WhatsApp's body parameters `{{1}}…{{n}}`. The DLT SMS sends the
   * rendered text, which must match the registration with these values in its `{#var#}` slots.
   */
  variables?: (params: Record<string, unknown>) => string[];
  /**
   * PHARMACY P6 — `false` when a patient message that cannot be delivered is NOT a phone call for the
   * duty manager (`alerts/consumer.ts` raises the `manual_notify` desk task otherwise). A bill receipt
   * the patient already holds on paper, and a courtesy reminder, are not worth a person's call; a report
   * that is ready is. Absent = the desk task, as every template before this one.
   */
  deskFlagOnFailure?: false;
  /**
   * IPD E2.3 (#727) — the pump SUPPRESSES every row of this template with this reason instead of sending it. For a
   * template that no provider may carry yet: business-initiated WhatsApp needs a Meta-approved template, a live DLT SMS
   * needs a registered id, and the daily-totals message goes to the ATTENDANT, whom the pump cannot address (it sends a
   * patient row to the patient's own phone). The row is still the record that the message was due (goal G10 reads
   * it); removing this field is the act that starts sending, after approval and a recipient seam.
   */
  heldReason?: "template_pending";
  /**
   * #761 — WHO a patient-audience row is addressed to. Absent = the patient, on their own phone (every template before
   * this one). `"attendant"` = the patient's registered attendant, resolved AT SEND TIME by the pump's recipient seam
   * (`NotifyPumpOptions.recipientResolvers.attendant`) from the references in `params` — never a phone in params. With
   * no seam installed the row is undeliverable `no_phone`: it never falls back to the patient's phone.
   */
  recipient?: "attendant";
  /**
   * #761 — SENT ONLY AS AN APPROVED TEMPLATE. A rung whose provider id is not configured (WhatsApp: the approved template
   * name; SMS: the DLT content-template id), or whose adapter is a console sink, leaves the ladder; with no rung left the
   * row is suppressed `template_pending` before any adapter is called. Free text never leaves for such a template.
   */
  requiresApprovedTemplate?: true;
};

const HOUR_MS = 60 * 60 * 1000;
const IST_TIME_ZONE = "Asia/Kolkata";

// params is Record<string, unknown> by D8's own type — these read a field defensively rather than
// asserting a cast, since a template's only contract with its caller is the producing event's
// payload shape, not a runtime guarantee this file can check.
function paramStr(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  return typeof value === "string" ? value : String(value);
}

/**
 * E3.2 (#595) — the relay's `kind` word, said in words for the kinds that have them. A kind with no
 * entry prints its word as before. A CLOSED table keyed by the kind word: nothing from an alert's
 * title or body can reach it, so it can carry no patient, UHID or value.
 */
const RELAY_KIND_WORDS: Record<string, { en: string; hi: string }> = {
  lab_critical: { en: "Critical lab result waiting", hi: "क्रिटिकल लैब रिपोर्ट प्रतीक्षा में" },
};
function relayKind(params: Record<string, unknown>, lang: "en" | "hi"): string {
  const kind = paramStr(params, "kind");
  return RELAY_KIND_WORDS[kind]?.[lang] ?? kind;
}

// serviceDate is an ISO calendar date ("YYYY-MM-DD", opd/events.ts's `isoDate`) — anchor it at
// IST midnight so the formatted day never shifts across the UTC boundary.
function formatServiceDate(params: Record<string, unknown>): string {
  const d = new Date(`${paramStr(params, "serviceDate")}T00:00:00+05:30`);
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: IST_TIME_ZONE }).format(d);
}

// slotStart is a full ISO instant (opd/events.ts's `iso`) — format the clock time a patient reads.
function formatSlotTime(params: Record<string, unknown>): string {
  const d = new Date(paramStr(params, "slotStart"));
  return new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: IST_TIME_ZONE }).format(d);
}

const expiresAtSlotStart = (params: Record<string, unknown>): Date => new Date(paramStr(params, "slotStart"));

// 18-S RS3 T4 — the imaging slot's DAY, from the full instant (the OPD templates carry a separate
// `serviceDate`; an imaging booking carries only its instant).
function formatSlotDay(params: Record<string, unknown>): string {
  const d = new Date(paramStr(params, "slotStart"));
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: IST_TIME_ZONE }).format(d);
}

// #1085 — a follow-up's due DAY ("YYYY-MM-DD"), anchored at IST midnight like `formatServiceDate`.
function formatDueDay(params: Record<string, unknown>): string {
  const d = new Date(`${paramStr(params, "dueOn")}T00:00:00+05:30`);
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: IST_TIME_ZONE }).format(d);
}

// 18-S RS3 T4 — the prep keys `modules/radiology/prep.ts` derives, as instructions. Kept here rather
// than imported (GC12: this module imports no module); an unknown key renders nothing.
const IMAGING_PREP_TEXT: Record<string, Record<"en" | "hi", string>> = {
  nil_by_mouth_4h: { en: "nothing to eat for 4 hours (water is fine until 2 hours before).", hi: "4 घंटे पहले से कुछ न खाएँ (2 घंटे पहले तक पानी पी सकते हैं)।" },
  creatinine_report: { en: "bring a creatinine report from the last 30 days, if you have one.", hi: "पिछले 30 दिनों की क्रिएटिनिन रिपोर्ट हो तो साथ लाएँ।" },
  fasting_6h: { en: "nothing to eat for 6 hours.", hi: "6 घंटे पहले से कुछ न खाएँ।" },
  full_bladder: { en: "drink 4-5 glasses of water an hour before and do not pass urine.", hi: "एक घंटा पहले 4-5 गिलास पानी पिएँ और पेशाब न करें।" },
  metal_and_implants: { en: "tell the desk about any pacemaker, implant or metal in the body.", hi: "पेसमेकर, इम्प्लांट या शरीर में किसी धातु के बारे में डेस्क को बताएँ।" },
  id_and_referral: { en: "bring a photo ID and the doctor's referral slip.", hi: "फोटो पहचान पत्र और डॉक्टर की पर्ची साथ लाएँ।" },
};

function imagingPrepLines(params: Record<string, unknown>, lang: "en" | "hi"): string {
  const keys = Array.isArray(params.prep) ? params.prep : [];
  return keys
    .map((k) => (typeof k === "string" ? IMAGING_PREP_TEXT[k]?.[lang] : undefined))
    .filter((line): line is string => line !== undefined)
    .join(" ");
}

/**
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * PHARMACY P6 — THE PHARMACY'S TWO PATIENT MESSAGES, AND WHAT THEY MAY NOT SAY
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * **No drug is named, and no diagnosis can be inferred.** A message sits on a lock screen in a shared
 * house, in a chat backup and with a telecom operator; "your Tenofovir" or "your Olanzapine" is a
 * diagnosis delivered to whoever holds the phone, and a Schedule X, NDPS or H1 name must never leave the
 * building at all. The bill says the hospital, the bill number, the amount and the day — the printed
 * bill at the counter carries the lines. The reminder says the day the medicines were bought. A
 * producer that is ever allowed to add names (an owner flag, OFF) passes them in `drugs`, already
 * filtered; these bodies never look anything up.
 *
 * Plain "Rs", not "₹", in English: the rupee sign turns an SMS into UCS-2 and halves what one segment
 * carries. The Hindi bodies are UCS-2 regardless.
 *
 * Both name a phone number only as a param (`contactPhone`), and neither says "reply STOP": no inbound
 * route exists to hear a reply, so the reminder tells the patient where a stop IS heard — the counter.
 */
/** `YYYY-MM-DD` (an IST calendar date) → "26 Sep 2026". */
function formatIsoDay(params: Record<string, unknown>, key: string): string {
  const d = new Date(`${paramStr(params, key)}T00:00:00+05:30`);
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: IST_TIME_ZONE }).format(d);
}

/** Paise → "1,234.50" (Indian grouping, two decimals). */
function formatRupees(params: Record<string, unknown>): string {
  const paise = Number(params.amountPaise);
  return (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** The optional, pre-filtered names: " (A, B)" or nothing. */
function drugsClause(params: Record<string, unknown>): string {
  const v = params.drugs;
  return typeof v === "string" && v.trim() !== "" ? ` (${v.trim()})` : "";
}

const pharmacyTemplates: Record<string, NotificationTemplate> = {
  /**
   * Producer: `dispense.handed_over` and `retail.sold` (modules/pharmacy/messages.ts), ONCE per invoice.
   * Transactional — the receipt of money the patient has just paid — so it goes to the number on record
   * unless they opted out of everything. Routine, so a bill paid at 23:00 waits for 08:00 (D7, the same
   * law as every routine patient message). Dies 48 h after the sale: a receipt two days late is noise.
   * SMS first: a pharmacy bill is the one message a patient expects as a text.
   */
  pharmacy_bill_ready: {
    key: "pharmacy_bill_ready",
    version: 1,
    class: "transactional",
    audience: "patient",
    urgency: "routine",
    channels: ["sms", "whatsapp"],
    waApprovalStatus: "not_submitted",
    deskFlagOnFailure: false,
    expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 48 * HOUR_MS),
    variables: (params) => [paramStr(params, "hospital"), paramStr(params, "billNo"), formatRupees(params), formatIsoDay(params, "paidOn")],
    render: {
      en: (params) =>
        `${paramStr(params, "hospital")} pharmacy: bill ${paramStr(params, "billNo")} for Rs ${formatRupees(params)} is paid (${formatIsoDay(params, "paidOn")}). Keep this message; the counter gives a printed copy on request.`,
      hi: (params) =>
        `${paramStr(params, "hospital")} फार्मेसी: बिल ${paramStr(params, "billNo")}, राशि ₹${formatRupees(params)}, का भुगतान हो गया (${formatIsoDay(params, "paidOn")})। यह संदेश रखें; छपी प्रति काउंटर पर कभी भी मिल जाएगी।`,
    },
  },

  /**
   * Producer: the daily refill job (`runRefillReminders`), ONCE per dispense. It needs the patient's
   * OPT-IN to refill reminders (`requiresOptIn`) — TRAI's "service explicit" class and a DPDP purpose of
   * its own — recorded with who asked, when and where. Routine: quiet hours hold it (21:00–08:00 IST).
   * Dies at the end of the day the medicines run out: after that it is not a reminder, it is a lapse.
   */
  pharmacy_refill_due: {
    key: "pharmacy_refill_due",
    version: 1,
    class: "transactional",
    audience: "patient",
    urgency: "routine",
    channels: ["sms", "whatsapp"],
    waApprovalStatus: "not_submitted",
    requiresOptIn: "refill_reminders",
    deskFlagOnFailure: false,
    expiresAt: (params) => new Date(new Date(`${paramStr(params, "runsOutOn")}T00:00:00+05:30`).getTime() + 24 * HOUR_MS),
    variables: (params) => [paramStr(params, "hospital"), formatIsoDay(params, "since"), paramStr(params, "contactPhone")],
    render: {
      en: (params) =>
        `${paramStr(params, "hospital")}: your medicines${drugsClause(params)} from ${formatIsoDay(params, "since")} may be running low. Please visit the hospital pharmacy or call ${paramStr(params, "contactPhone")}. To stop these reminders, tell the pharmacy.`,
      hi: (params) =>
        `${paramStr(params, "hospital")}: ${formatIsoDay(params, "since")} को ली गई आपकी दवाइयाँ${drugsClause(params)} जल्द ख़त्म हो सकती हैं। कृपया अस्पताल की फार्मेसी आएँ या ${paramStr(params, "contactPhone")} पर कॉल करें। ये याद-संदेश बंद कराने के लिए फार्मेसी में बताएँ।`,
    },
  },
};
/** Paise param → "1,234" (whole rupees, Indian grouping) — the family's message carries rounded totals only. */
function rupeesOf(params: Record<string, unknown>, key: string): string {
  return Math.round(Number(params[key]) / 100).toLocaleString("en-IN");
}

/** The same, signed ("-1,200" when the patient owes): one variable whatever the sign, so an approved template stays fixed. */
function signedRupeesOf(params: Record<string, unknown>, key: string): string {
  const rupees = Math.round(Number(params[key]) / 100);
  return `${rupees < 0 ? "-" : ""}${Math.abs(rupees).toLocaleString("en-IN")}`;
}

/** #761 — the bill desk's phone, supplied at send time by the attendant seam (`renderParams.deskPhone`), or absent. */
function deskPhoneOf(params: Record<string, unknown>): string | null {
  const v = params.deskPhone;
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/**
 * ═══ IPD E2.3 (#727) / #761 — THE DAILY TOTALS TO THE ATTENDANT, AND WHAT IT MAY NOT SAY ═══
 *
 * Template variables only, in this order: the patient's first name (the alias for a confidential patient, chosen by the
 * producer), the bill so far, the deposit balance (negative = the patient owes) and the bill desk's phone. NO line item,
 * no diagnosis, no ward, no bed, no doctor, no clinical word — a line item can reveal a diagnosis (spec SPEC-ipd-core
 * §4.3); line items are at the desk or behind the OTP link (E3.3). Producer: `modules/ipd/daily-totals.ts`, once per
 * admission per IST day.
 *
 * RECIPIENT (#761): the registered attendant, resolved at send time by the IPD seam from `attendant` / `attendantRef`
 * (`recipient: "attendant"`). SENDING (#761): only as an approved template (`requiresApprovedTemplate`) — with no approved
 * WhatsApp name or DLT id configured the pump records the row suppressed `template_pending` ("not sent: template not
 * configured" on the bill desk) and calls no adapter.
 */
const ipdTemplates: Record<string, NotificationTemplate> = {
  "ipd.daily_totals": {
    key: "ipd.daily_totals",
    version: 2,
    class: "transactional",
    audience: "patient",
    urgency: "routine",
    channels: ["whatsapp", "sms"],
    waApprovalStatus: "not_submitted",
    deskFlagOnFailure: false,
    recipient: "attendant",
    requiresApprovedTemplate: true,
    // Dies at the end of the IST day after the one it reports: tomorrow's message supersedes it.
    expiresAt: (params) => new Date(new Date(`${paramStr(params, "billDate")}T00:00:00+05:30`).getTime() + 48 * HOUR_MS),
    variables: (params) => [
      paramStr(params, "name"), rupeesOf(params, "totalPaise"), signedRupeesOf(params, "balancePaise"), deskPhoneOf(params) ?? "",
    ],
    render: {
      en: (params) => {
        const desk = deskPhoneOf(params);
        return `Hospital bill for ${paramStr(params, "name")}: total so far Rs ${rupeesOf(params, "totalPaise")}, ` +
          `deposit balance Rs ${signedRupeesOf(params, "balancePaise")}. For details call the billing desk${desk === null ? "" : ` on ${desk}`}.`;
      },
      hi: (params) => {
        const desk = deskPhoneOf(params);
        return `${paramStr(params, "name")} का अस्पताल बिल: अब तक कुल ₹${rupeesOf(params, "totalPaise")}, ` +
          `जमा शेष ₹${signedRupeesOf(params, "balancePaise")}। विवरण के लिए बिलिंग डेस्क${desk === null ? "" : ` (${desk})`} पर कॉल करें।`;
      },
    },
  },
};

/**
 * MEDICAL CAMPS #1156 (decision 0107) — the camp-day message and the reminder the day before the slot.
 *
 * Producer: `modules/camps/messages.ts`, when the pass is issued (and again when a slot is rebooked). The
 * camp checks its own per-registration consent before it enqueues: no consent, no row. The `_wa` twins
 * carry ONLY WhatsApp, for a patient who agreed to WhatsApp and not to SMS — a fallback onto a channel the
 * patient never agreed to would be a message without consent (spec D3).
 *
 * What a body may say: the camp, the doctor, the slot, the pass code and the hospital's number. NOT a
 * reading, a finding or a diagnosis — these bodies leave the hospital (a chat backup, a telecom operator).
 * Routine: quiet hours hold them (21:00–08:00 IST). Every row carries `ref_type = 'camp_registration'`,
 * so a hospital visit expires whatever is still queued (`expireByRef`).
 */
function campVisitClause(params: Record<string, unknown>, lang: "en" | "hi"): string {
  const day = params.slotDay;
  if (typeof day !== "string" || day === "") {
    return lang === "en" ? "Come to the hospital any day before the pass ends." : "पास ख़त्म होने से पहले किसी भी दिन अस्पताल आएँ।";
  }
  return lang === "en"
    ? `${paramStr(params, "doctor")} will see you at the hospital on ${formatIsoDay(params, "slotDay")} at ${paramStr(params, "slotTime")}.`
    : `${paramStr(params, "doctor")} आपको ${formatIsoDay(params, "slotDay")} को ${paramStr(params, "slotTime")} बजे अस्पताल में देखेंगे।`;
}
function campBooked(key: string, channels: NotifyChannel[]): NotificationTemplate {
  return {
    key, version: 1, class: "transactional", audience: "patient", urgency: "routine", channels,
    waApprovalStatus: "not_submitted", deskFlagOnFailure: false,
    expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 48 * HOUR_MS),
    variables: (params) => [
      paramStr(params, "hospital"), paramStr(params, "place"), campVisitClause(params, "en"), paramStr(params, "code"),
      formatIsoDay(params, "validTill"), paramStr(params, "contactPhone"),
    ],
    render: {
      en: (params) =>
        `${paramStr(params, "hospital")}: thank you for coming to our health camp at ${paramStr(params, "place")}. ${campVisitClause(params, "en")} Show pass ${paramStr(params, "code")} for a free consult, valid till ${formatIsoDay(params, "validTill")}. Bring your camp card. Questions: ${paramStr(params, "contactPhone")}. Reply STOP to stop these messages.`,
      hi: (params) =>
        `${paramStr(params, "hospital")}: ${paramStr(params, "place")} में हमारे स्वास्थ्य कैंप में आने के लिए धन्यवाद। ${campVisitClause(params, "hi")} मुफ़्त परामर्श के लिए पास ${paramStr(params, "code")} दिखाएँ, ${formatIsoDay(params, "validTill")} तक मान्य। कैंप कार्ड साथ लाएँ। जानकारी: ${paramStr(params, "contactPhone")}। संदेश बंद करने के लिए STOP लिखकर भेजें।`,
    },
  };
}
function campReminder(key: string, channels: NotifyChannel[]): NotificationTemplate {
  return {
    key, version: 1, class: "transactional", audience: "patient", urgency: "routine", channels,
    waApprovalStatus: "not_submitted", deskFlagOnFailure: false,
    // Dies at the slot: a reminder after the visit time is not a reminder.
    expiresAt: (params, occurredAt) => {
      const at = params.slotStart;
      return typeof at === "string" && !Number.isNaN(Date.parse(at)) ? new Date(at) : new Date(occurredAt.getTime() + 24 * HOUR_MS);
    },
    variables: (params) => [paramStr(params, "hospital"), campVisitClause(params, "en"), paramStr(params, "code"), paramStr(params, "contactPhone")],
    render: {
      en: (params) =>
        `${paramStr(params, "hospital")} reminder: ${campVisitClause(params, "en")} Bring your camp card and medicines. Your consult is free with pass ${paramStr(params, "code")}. To change the time call ${paramStr(params, "contactPhone")}. Reply STOP to stop these messages.`,
      hi: (params) =>
        `${paramStr(params, "hospital")} याद-संदेश: ${campVisitClause(params, "hi")} कैंप कार्ड और दवाइयाँ साथ लाएँ। पास ${paramStr(params, "code")} से परामर्श मुफ़्त है। समय बदलने के लिए ${paramStr(params, "contactPhone")} पर कॉल करें। संदेश बंद करने के लिए STOP लिखकर भेजें।`,
    },
  };
}
const campTemplates: Record<string, NotificationTemplate> = {
  patient_camp_booked: campBooked("patient_camp_booked", ["whatsapp", "sms"]),
  patient_camp_booked_wa: campBooked("patient_camp_booked_wa", ["whatsapp"]),
  patient_camp_reminder: campReminder("patient_camp_reminder", ["whatsapp", "sms"]),
  patient_camp_reminder_wa: campReminder("patient_camp_reminder_wa", ["whatsapp"]),
};

export const notificationTemplates: Record<string, NotificationTemplate> = {
  // Producer: patient.registered (modules/patients/events.ts). D8: patient/routine, dies 24h
  // after registration — a welcome nobody read in a day is stale, not late.
  patient_welcome: {
    key: "patient_welcome",
    version: 1,
    class: "transactional",
    audience: "patient",
    urgency: "routine",
    waApprovalStatus: "not_submitted",
    expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 24 * HOUR_MS),
    render: {
      en: (params) =>
        `Welcome to the hospital. Your UHID is ${paramStr(params, "uhid")}. Please keep this number safe — you will need it for every future visit.`,
      hi: (params) =>
        `अस्पताल में आपका स्वागत है। आपका UHID ${paramStr(params, "uhid")} है। कृपया इसे सुरक्षित रखें — आगे की हर विज़िट में यह नंबर चाहिए होगा।`,
    },
  },

  // Producer: appointment.booked (modules/opd/events.ts). D8: patient/routine, dies at slotStart
  // — a confirmation for an appointment already past has nothing left to confirm.
  appointment_confirmed: {
    key: "appointment_confirmed",
    version: 1,
    class: "transactional",
    audience: "patient",
    urgency: "routine",
    waApprovalStatus: "not_submitted",
    expiresAt: (params) => expiresAtSlotStart(params),
    render: {
      en: (params) => `Your appointment is confirmed for ${formatServiceDate(params)} at ${formatSlotTime(params)}.`,
      hi: (params) => `आपकी अपॉइंटमेंट ${formatServiceDate(params)} को ${formatSlotTime(params)} बजे के लिए पक्की है।`,
    },
  },

  // Producer: appointment.booked, scheduled slotStart − 24h (D13). D8: patient/routine, dies at
  // slotStart — same anchor as the confirmation, same reasoning (D5).
  appointment_reminder: {
    key: "appointment_reminder",
    version: 1,
    class: "transactional",
    audience: "patient",
    urgency: "routine",
    waApprovalStatus: "not_submitted",
    expiresAt: (params) => expiresAtSlotStart(params),
    render: {
      en: (params) =>
        `Reminder: your appointment is on ${formatServiceDate(params)} at ${formatSlotTime(params)}. Please arrive 15 minutes early.`,
      hi: (params) =>
        `याद दिलाना: आपकी अपॉइंटमेंट ${formatServiceDate(params)} को ${formatSlotTime(params)} बजे है। कृपया 15 मिनट पहले पहुँचें।`,
    },
  },

  // Producer: escalation.triggered, per resolvedUserId (kernel/workflow/events.ts, D13). D8:
  // staff/urgent, dies 4h after the escalation fired — a stale escalation message is misleading,
  // not merely late. GC5/N10: no patient identity anywhere in this body — defKey/state/rung/role
  // are the ENTIRE params, exactly the producing event's structural fields.
  staff_escalation: {
    key: "staff_escalation",
    version: 1,
    class: "transactional",
    audience: "staff",
    urgency: "urgent",
    waApprovalStatus: "not_submitted",
    expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 4 * HOUR_MS),
    render: {
      en: (params) =>
        `Escalation: "${paramStr(params, "defKey")}" is at state "${paramStr(params, "state")}" (rung ${paramStr(params, "rung")}, role ${paramStr(params, "role")}). Please review.`,
      hi: (params) =>
        `एस्केलेशन: "${paramStr(params, "defKey")}" "${paramStr(params, "state")}" स्थिति में है (चरण ${paramStr(params, "rung")}, भूमिका ${paramStr(params, "role")})। कृपया समीक्षा करें।`,
    },
  },

  // Producer: escalation.triggered when fallbackExhausted, per owner-role holder (D13, fix 11's
  // owner-SMS half). D8: owner/urgent, dies 4h after the escalation fired. D6/fix 11: this
  // template narrows its own ladder to SMS only — the owner matrix is real-time and an SMS is the
  // channel fix 11 names, not a WhatsApp-first default. Same GC5/N10 body rule as the staff copy.
  owner_escalation_sms: {
    key: "owner_escalation_sms",
    version: 1,
    class: "transactional",
    audience: "owner",
    urgency: "urgent",
    channels: ["sms"],
    waApprovalStatus: "not_submitted",
    expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 4 * HOUR_MS),
    render: {
      en: (params) =>
        `URGENT: "${paramStr(params, "defKey")}" escalation exhausted at rung ${paramStr(params, "rung")} (state "${paramStr(params, "state")}", role ${paramStr(params, "role")}). Please act.`,
      hi: (params) =>
        `अत्यावश्यक: "${paramStr(params, "defKey")}" एस्केलेशन चरण ${paramStr(params, "rung")} पर समाप्त (स्थिति "${paramStr(params, "state")}", भूमिका ${paramStr(params, "role")})। कृपया कार्रवाई करें।`,
    },
  },

  /**
   * ═══ PLAN 17 §9.2 F3 / 17b T7 — **THE FOURTH KERNEL EDIT OF THE LAB'S BUILD, AND THE ONLY ONE
   * THIS PHASE MAKES.** ═══
   *
   * Producer: `lab.report_published` and `lab.report_amended` (modules/lab/reports.ts). The phase
   * document imagined `modules/lab/notify-templates.ts`; spike S7 found that this registry is a
   * CLOSED literal with no registration function, so a module cannot register a template and the
   * append lands here. Disclosed rather than absorbed: Plan 17 said three kernel edits and the true
   * number is four.
   *
   * ═══ TOKEN-ONLY: NO RESULT VALUE, NO ANALYTE NAME, NOT EVEN THE TEST (02 J3 / R-020) ═══
   *
   * The body says a report is ready and where to collect it, and that is the whole of it. There is
   * no patient-facing deep link before 22c-F, so there is nothing to link to — and a WhatsApp
   * message carrying a haemoglobin, or even the word "HIV", lands on a lock screen that a family
   * shares (E46). `orderNo` is the counter's own reference and is what a patient reads out at the
   * window; it names no test.
   *
   * D5 — it dies **72 hours** after publication. A report is collected at a counter and a notice
   * older than three days is a notice the patient has either acted on or forgotten; re-sending it
   * a week later would be a message about a document already in their hand.
   */
  patient_lab_report_ready: {
    key: "patient_lab_report_ready",
    version: 1,
    class: "transactional",
    audience: "patient",
    urgency: "routine",
    waApprovalStatus: "not_submitted",
    expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 72 * HOUR_MS),
    render: {
      en: (params) =>
        `Your laboratory report for ${paramStr(params, "orderNo")} is ready. Please collect it from the hospital reception. Bring this message and a photo ID.`,
      hi: (params) =>
        `${paramStr(params, "orderNo")} की आपकी प्रयोगशाला रिपोर्ट तैयार है। कृपया इसे अस्पताल के रिसेप्शन से प्राप्त करें। यह संदेश और एक फोटो पहचान पत्र साथ लाएँ।`,
    },
  },

  /**
   * ═══ PLAN 18a T2 — THE IMAGING REPORT NOTICE, AND IT CARRIES THE ORDER NUMBER AND NOTHING ELSE ═══
   *
   * The lab's twin above is the template this is modelled on, deliberately down to the omissions.
   *
   * **It names no study, no modality and no body part.** "Your CT head report is ready" on a lock
   * screen tells whoever is holding the phone that this person had a head scan, and a message a
   * husband reads is the exact disclosure DD11's alias rules exist to prevent. An obstetric
   * ultrasound makes that concrete in the worst way: in a PCPNDT context a notice naming the study
   * is a notice about a pregnancy, sent to a household. So the notice is a TOKEN — an order number
   * and an instruction to come to a counter — and the report itself is handed over in person
   * against an ID.
   *
   * `transactional`, so it is not subject to the marketing consent gate: a person who asked for a
   * scan is expecting to hear that it is ready, and D3's quiet-hours rule does not apply to a
   * document they are waiting for.
   *
   * 72 hours, the lab's number and for the lab's reason: a report is collected at a counter, and a
   * notice older than three days is one the patient has either acted on or forgotten.
   */
  imaging_report_ready: {
    key: "imaging_report_ready",
    version: 1,
    class: "transactional",
    audience: "patient",
    urgency: "routine",
    waApprovalStatus: "not_submitted",
    expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 72 * HOUR_MS),
    render: {
      en: (params) =>
        `Your imaging report for ${paramStr(params, "orderNo")} is ready. Please collect it from the hospital reception. Bring this message and a photo ID.`,
      hi: (params) =>
        `${paramStr(params, "orderNo")} की आपकी इमेजिंग रिपोर्ट तैयार है। कृपया इसे अस्पताल के रिसेप्शन से प्राप्त करें। यह संदेश और एक फोटो पहचान पत्र साथ लाएँ।`,
    },
  },

  /**
   * 18-S RS3 T4 — THE IMAGING DESK'S APPOINTMENT AND PREP MESSAGE. Producer: `scheduleStudy` and
   * `rescheduleStudy` (modules/radiology/schedule.ts), in the booking's own transaction; a move,
   * a no-show or a cancel expires the queued one by ref (`imaging_study`, the study id).
   *
   * It names the ACCESSION (the token on the slip), the day and the time, and the prep as
   * instructions — never the study, for `imaging_report_ready`'s reason: "your obstetric
   * ultrasound" on a household phone is a notice about a pregnancy. The producer sends NO prep for
   * a PCPNDT study, because "a full bladder" would say what the scan is. Prep arrives as KEYS
   * (`modules/radiology/prep.ts`); an unknown key renders nothing rather than a guess. Dies at the
   * slot, like the OPD confirmation. `not_submitted` at Meta: this row is RECORDED, and the
   * WhatsApp provider that would send it is not on main.
   */
  imaging_appointment_booked: {
    key: "imaging_appointment_booked",
    version: 1,
    class: "transactional",
    audience: "patient",
    urgency: "routine",
    waApprovalStatus: "not_submitted",
    /** The patient left the counter holding the slip with the same slot and prep on it. */
    deskFlagOnFailure: false,
    expiresAt: (params) => expiresAtSlotStart(params),
    render: {
      en: (params) => {
        const prep = imagingPrepLines(params, "en");
        return `Your imaging appointment ${paramStr(params, "accessionNo")} is on ${formatSlotDay(params)} at ${formatSlotTime(params)}.`
          + (prep === "" ? "" : ` Before you come: ${prep}`)
          + " Please bring this message and a photo ID.";
      },
      hi: (params) => {
        const prep = imagingPrepLines(params, "hi");
        return `आपकी इमेजिंग जांच ${paramStr(params, "accessionNo")} ${formatSlotDay(params)} को ${formatSlotTime(params)} बजे है।`
          + (prep === "" ? "" : ` आने से पहले: ${prep}`)
          + " कृपया यह संदेश और एक फोटो पहचान पत्र साथ लाएँ।";
      },
    },
  },

  /**
   * #1085 (IM6c) — THE DAY-BEFORE REMINDER. Producer: the 08:00 IST morning sweep
   * (modules/radiology/automation.ts), once, for a slot TOMORROW booked two or more days ahead, and
   * only while the HOD's `patient_reminders` switch is on — it starts OFF and stays off until the
   * WhatsApp and SMS templates are approved (ruling 0098 §2). The booking message's words and its
   * omissions: the accession, the day and the time, never the study. Dies at the slot; a move, a
   * no-show or a cancel expires it by ref with the booking message.
   */
  imaging_appointment_reminder: {
    key: "imaging_appointment_reminder",
    version: 1,
    class: "transactional",
    audience: "patient",
    urgency: "routine",
    waApprovalStatus: "not_submitted",
    /** A courtesy: the patient holds the slip; a missed reminder is not a phone call for the desk. */
    deskFlagOnFailure: false,
    expiresAt: (params) => expiresAtSlotStart(params),
    render: {
      en: (params) =>
        `Reminder: your imaging appointment ${paramStr(params, "accessionNo")} is tomorrow, ${formatSlotDay(params)} at ${formatSlotTime(params)}. Please bring this message and a photo ID.`,
      hi: (params) =>
        `याद दिलाना: आपकी इमेजिंग जांच ${paramStr(params, "accessionNo")} कल, ${formatSlotDay(params)} को ${formatSlotTime(params)} बजे है। कृपया यह संदेश और एक फोटो पहचान पत्र साथ लाएँ।`,
    },
  },

  /**
   * #1085 (IM6c) — A FOLLOW-UP HAS COME DUE. Producer: the same sweep, once per follow-up on its due day,
   * behind the same switch. It names NOTHING clinical — not the study, not the finding, not the
   * interval — only that a follow-up visit was advised and from which day: "a follow-up CT for the
   * nodule" on a household phone is a diagnosis. Seven days, then it is the desk's phone call
   * (`followupBoard`), not a message.
   */
  imaging_followup_due: {
    key: "imaging_followup_due",
    version: 1,
    class: "transactional",
    audience: "patient",
    urgency: "routine",
    waApprovalStatus: "not_submitted",
    deskFlagOnFailure: false,
    expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 7 * 24 * HOUR_MS),
    render: {
      en: (params) =>
        `Your doctor advised a follow-up imaging visit from ${formatDueDay(params)}. Please contact the hospital reception to book it.`,
      hi: (params) =>
        `आपके डॉक्टर ने ${formatDueDay(params)} से फॉलो-अप इमेजिंग जांच की सलाह दी है। बुकिंग के लिए कृपया अस्पताल के रिसेप्शन से संपर्क करें।`,
    },
  },

  /**
   * ═══════════════════════════════════════════════════════════════════════════════════════════
   * PHASE O T4 — THE THREE STAFF RELAY TEMPLATES, AND WHAT THEY MAY NOT SAY
   * ═══════════════════════════════════════════════════════════════════════════════════════════
   *
   * `runReachLadder` relays an unread staff ALERT onto a louder channel. What it relays is the
   * spine's own four words and nothing else — **kind, lane, remaining minutes, link** (O10,
   * R10). Not the patient. Not a staff member's health fact. Not a rupee amount, not even as a
   * number the reader could infer one from: an amount travels as a BAND or not at all, and
   * these three carry neither.
   *
   * The reason is that these bodies leave the hospital. A push notification sits on a lock
   * screen in a shared house; a WhatsApp message sits in a chat backup; an SMS sits with a
   * telecom operator. The in-app alert the relay points at is where the detail lives, behind a
   * permission-checked route — which is what the `link` is for.
   *
   * `paramStr` is the only way any of them reads a param, so a caller that passes an object
   * gets `[object Object]` in the body rather than a leak. The params are exactly four and
   * `templates.test.ts` asserts the bodies against a params object carrying a patient's name to
   * prove the omission is real rather than incidental.
   */

  // Producer: `runReachLadder` for an alert in the `now` lane. URGENT, so quiet hours never
  // defer it (D7) and the night supervisor's exemption is not even consulted.
  staff_alert_relay_now: {
    key: "staff_alert_relay_now",
    version: 1,
    class: "transactional",
    audience: "staff",
    // THE FULL STAFF LADDER, IN ITS CANONICAL ORDER, AND THE ROW'S `rung` PICKS ONE OF THEM.
    // `runReachLadder` chooses the channel from the PERSON's ladder and then sets `rung` to
    // that channel's index here, so the pump sends on the channel the relay decided rather
    // than re-deriving one from `DEFAULT_CHANNELS` (which is the patient ladder and has no
    // browser rung at all).
    channels: ["web_push", "whatsapp", "sms"],
    urgency: "urgent",
    waApprovalStatus: "not_submitted",
    // Two hours. A "now" obligation that nobody has read in two hours is not going to be
    // answered by this message; it is the role ladder's problem by then.
    expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 2 * HOUR_MS),
    render: {
      en: (params) =>
        `${relayKind(params, "en")} · now · ${paramStr(params, "remainingMinutes")} min left. Open: ${paramStr(params, "link")}`,
      hi: (params) =>
        `${relayKind(params, "hi")} · अभी · ${paramStr(params, "remainingMinutes")} मिनट शेष। खोलें: ${paramStr(params, "link")}`,
    },
  },

  // Producer: `runReachLadder` for the `today` and `can_wait` lanes. ROUTINE, so quiet hours
  // DO defer it — that is the whole difference between this template and the one above, and it
  // is why they are two templates rather than one with a variable word.
  staff_alert_relay_later: {
    key: "staff_alert_relay_later",
    version: 1,
    class: "transactional",
    audience: "staff",
    // THE FULL STAFF LADDER, IN ITS CANONICAL ORDER, AND THE ROW'S `rung` PICKS ONE OF THEM.
    // `runReachLadder` chooses the channel from the PERSON's ladder and then sets `rung` to
    // that channel's index here, so the pump sends on the channel the relay decided rather
    // than re-deriving one from `DEFAULT_CHANNELS` (which is the patient ladder and has no
    // browser rung at all).
    channels: ["web_push", "whatsapp", "sms"],
    urgency: "routine",
    waApprovalStatus: "not_submitted",
    expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 24 * HOUR_MS),
    render: {
      en: (params) =>
        `${relayKind(params, "en")} · ${paramStr(params, "lane")} · ${paramStr(params, "remainingMinutes")} min left. Open: ${paramStr(params, "link")}`,
      hi: (params) =>
        `${relayKind(params, "hi")} · ${paramStr(params, "lane")} · ${paramStr(params, "remainingMinutes")} मिनट शेष। खोलें: ${paramStr(params, "link")}`,
    },
  },

  // Producer: `runReachLadder` when a person has spent their hourly interrupt budget (R9). ONE
  // message saying how many things are waiting, instead of the seventh, eighth and ninth.
  // It carries a COUNT and no kinds: five obligations listed by kind is five leaks, not one.
  staff_alert_digest: {
    key: "staff_alert_digest",
    version: 1,
    class: "transactional",
    audience: "staff",
    // THE FULL STAFF LADDER, IN ITS CANONICAL ORDER, AND THE ROW'S `rung` PICKS ONE OF THEM.
    // `runReachLadder` chooses the channel from the PERSON's ladder and then sets `rung` to
    // that channel's index here, so the pump sends on the channel the relay decided rather
    // than re-deriving one from `DEFAULT_CHANNELS` (which is the patient ladder and has no
    // browser rung at all).
    channels: ["web_push", "whatsapp", "sms"],
    urgency: "routine",
    waApprovalStatus: "not_submitted",
    expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 12 * HOUR_MS),
    render: {
      en: (params) =>
        `${paramStr(params, "kind")} things are waiting for you. Open: ${paramStr(params, "link")}`,
      hi: (params) =>
        `${paramStr(params, "kind")} काम आपकी प्रतीक्षा में हैं। खोलें: ${paramStr(params, "link")}`,
    },
  },

  // PHARMACY P6 — the pharmacy's bill and refill reminder (defined above, with what they may not say).
  ...pharmacyTemplates,

  // IPD E2.3 (#727) — the daily totals to the registered attendant (defined below, with what it may not say).
  ...ipdTemplates,
  ...campTemplates,
};

export function templateByKey(key: string): NotificationTemplate {
  const template = notificationTemplates[key];
  if (!template) {
    throw new Error(`no notification template registered for key "${key}"`);
  }
  return template;
}
