import { notificationTemplates, templateByKey, type NotificationTemplate } from "./templates";

const OCCURRED_AT = new Date("2026-08-21T04:30:00.000Z");
const DEVANAGARI = /[ऀ-ॿ]/;

describe("the notification template registry (D8)", () => {
  it("keys every registry entry under its own `key` field", () => {
    for (const [registryKey, template] of Object.entries(notificationTemplates)) {
      expect(template.key).toBe(registryKey);
    }
  });

  it("versions every catalog template at 1 or higher", () => {
    for (const template of Object.values(notificationTemplates)) {
      expect(template.version).toBeGreaterThanOrEqual(1);
    }
  });

  it("ships D8's five catalog templates plus the lab's and imaging's notices and T4's three relays, nothing else", () => {
    expect(Object.keys(notificationTemplates).sort()).toEqual([
      "appointment_confirmed",
      "appointment_reminder",
      /** 18-S RS3 T4 — the imaging desk's appointment and prep message (recorded; the provider is not on main). */
      "imaging_appointment_booked",
      /** #1085 — the morning sweep's two patient reminders, behind the HOD's switch (off until approved). */
      "imaging_appointment_reminder",
      "imaging_followup_due",
      /** PLAN 18a T2 — the imaging twin of the lab's notice, same shape and same omissions. */
      "imaging_report_ready",
      // IPD E2.3 (#727, 2026-10-13): 12 -> 13, read off the red run — the daily totals to the attendant (held).
      "ipd.daily_totals",
      "owner_escalation_sms",
      /** PLAN 17 §9.2 F3 / 17b T7 — the fourth kernel edit of the lab's build (spike S7). */
      // MEDICAL CAMPS (#1156, decision 0107): +4 — the camp-day message and the reminder, each with a WhatsApp-only twin.
      "patient_camp_booked",
      "patient_camp_booked_wa",
      "patient_camp_reminder",
      "patient_camp_reminder_wa",
      "patient_lab_report_ready",
      "patient_welcome",
      // PHARMACY P6 (patient messages, 2026-09-26): 10 -> 12, read off the red run — the pharmacy's bill
      // and its opt-in refill reminder.
      "pharmacy_bill_ready",
      "pharmacy_refill_due",
      // PHASE O T4 (2026-09-21): 7 -> 10, read off the red run. The channel ladder's three —
      // the `now` relay, the `today`/`can_wait` relay, and R9's coalescing digest.
      "staff_alert_digest",
      "staff_alert_relay_later",
      "staff_alert_relay_now",
      "staff_escalation",
    ]);
  });

  /**
   * ═══ PHASE O T4 / V6 — WHAT THE THREE RELAYS MAY NOT SAY, WITH A FIXTURE THAT COULD SAY IT ═══
   *
   * These bodies LEAVE THE HOSPITAL: a push sits on a lock screen in a shared house, a WhatsApp
   * message sits in a chat backup, an SMS sits with a telecom operator. O10 and R10 give the
   * whole permitted vocabulary — kind, lane, remaining minutes, a link — and an amount travels
   * as a BAND or not at all.
   *
   * §3.14: an absence assertion whose fixture could never have produced the thing proves
   * nothing. So the params below carry a patient's name, her UHID, a rupee amount and a
   * diagnosis, in fields a careless template would interpolate — and the rendered bodies are
   * asserted to contain none of them, in BOTH languages.
   */
  it("V6: a relay body carries kind, lane, minutes and a link — never a patient, a rupee or a diagnosis", () => {
    const leaky = {
      kind: "escalation",
      lane: "now",
      remainingMinutes: "12",
      link: "/approvals?focus=ap-9",
      // None of these is a declared param. Every one of them is a field that exists on the
      // payloads these relays are built from, one property access away.
      patientName: "Asha Devi",
      uhid: "HMIS-00004242-7",
      amountPaise: 125000,
      amountRupees: "₹1,250",
      diagnosis: "pulmonary tuberculosis",
      staffName: "Dr Bala Ramesh",
    };
    for (const key of ["staff_alert_relay_now", "staff_alert_relay_later", "staff_alert_digest"]) {
      const template = notificationTemplates[key]!;
      for (const lang of ["en", "hi"] as const) {
        const body = template.render[lang](leaky);
        for (const forbidden of ["Asha Devi", "HMIS-00004242-7", "125000", "1,250", "tuberculosis", "Bala Ramesh"]) {
          expect(body).not.toContain(forbidden);
        }
        // …and it is not empty, which is the way an absence assertion passes for free.
        expect(body.length).toBeGreaterThan(10);
        expect(body).toContain("/approvals?focus=ap-9");
      }
    }
  });

  it("the `now` relay is URGENT and the `later` one is ROUTINE — that is the whole of quiet hours", () => {
    // Two templates rather than one with a variable word, and this is why: `quietHoursDeferral`
    // branches on urgency, so a single template could not both wake somebody at 02:00 for a
    // `now` obligation and hold a `can_wait` one until morning.
    expect(notificationTemplates.staff_alert_relay_now!.urgency).toBe("urgent");
    expect(notificationTemplates.staff_alert_relay_later!.urgency).toBe("routine");
    expect(notificationTemplates.staff_alert_digest!.urgency).toBe("routine");
    for (const key of ["staff_alert_relay_now", "staff_alert_relay_later", "staff_alert_digest"]) {
      expect(notificationTemplates[key]!.audience).toBe("staff");
      expect(notificationTemplates[key]!.class).toBe("transactional");
    }
  });

  /**
   * ═══ PLAN 18a T2 — THE IMAGING NOTICE CARRIES NO CLINICAL CONTENT EITHER ═══
   *
   * The lab's assertion below, transcribed for the modality vocabulary. The case that makes it
   * matter more here than there: an obstetric ultrasound notice naming the study is a notice about
   * a PREGNANCY, delivered to a household telephone. In a PCPNDT context that is not a privacy
   * inconvenience, it is the disclosure the statute is written about.
   */
  it("renders the imaging report-ready notice from the order number alone, naming no modality", () => {
    const template = notificationTemplates.imaging_report_ready!;
    const params = { orderNo: "R2608300012" };
    for (const lang of ["en", "hi"] as const) {
      const body = template.render[lang](params);
      expect(body).toContain("R2608300012");
      /**
       * No modality, no body part, no finding. **Word-bounded on purpose**: the first draft of this
       * assertion used a bare `/CT/i` and failed against the shipped string, because "colle(ct) it
       * from the hospital reception" contains it. A substring match over a two-letter modality is a
       * test that fails on ordinary English, not a test that catches a leak.
       */
      expect(body).not.toMatch(/\b(CT|MRI|USG|x-?ray|ultrasound|mammograph\w*|obstetric\w*|pregnan\w*|head|abdomen)\b/i);
    }
    expect([template.audience, template.class, template.channels])
      .toEqual(["patient", "transactional", undefined]);
    expect(template.expiresAt(params, OCCURRED_AT).toISOString())
      .toBe(new Date(OCCURRED_AT.getTime() + 72 * 60 * 60 * 1000).toISOString());
  });

  /**
   * ═══ 18-S RS3 T4 — THE APPOINTMENT MESSAGE NAMES THE SLOT AND THE PREP, NEVER THE STUDY ═══
   *
   * The same omission as the report notice above, for the same reason: "your obstetric ultrasound
   * at 11:00" on a household phone is a notice about a pregnancy. The body carries the accession
   * (the token on the slip), the day and time, and the prep keys rendered as instructions.
   */
  it("renders the imaging appointment from the accession, the slot and prep keys alone, naming no study", () => {
    const template = notificationTemplates.imaging_appointment_booked!;
    const params = { accessionNo: "X2608310001", slotStart: "2026-08-31T09:00:00.000Z", prep: ["nil_by_mouth_4h", "creatinine_report"] };
    for (const lang of ["en", "hi"] as const) {
      const body = template.render[lang](params);
      expect(body).toContain("X2608310001");
      expect(body).toContain("31");
      expect(body).not.toMatch(/\b(CT|MRI|USG|x-?ray|ultrasound|mammograph\w*|obstetric\w*|pregnan\w*|head|abdomen)\b/i);
    }
    expect(template.render.en(params)).toMatch(/4 hours/);
    expect(template.render.en(params)).toMatch(/creatinine/i);
    expect(template.render.hi(params)).toMatch(DEVANAGARI);
    /** No prep → no prep sentence, and nothing breaks. */
    expect(template.render.en({ ...params, prep: [] })).not.toMatch(/Before/);
    expect([template.audience, template.class, template.channels]).toEqual(["patient", "transactional", undefined]);
    expect(template.expiresAt(params, OCCURRED_AT).toISOString()).toBe("2026-08-31T09:00:00.000Z");
  });

  /**
   * #1085 — the morning sweep's two reminders say the time and the token, never the study or the finding.
   * The params carry a study name and a finding a careless template would interpolate (§3.14: an absence
   * assertion whose fixture could never produce the thing proves nothing).
   */
  it("renders the imaging reminder and the follow-up notice without the study or the finding", () => {
    const leaky = {
      accessionNo: "X2608310001", slotStart: "2026-09-01T05:00:00.000Z", dueOn: "2027-02-28",
      studyName: "CT chest", finding: "pulmonary nodule", recommendation: "CT at 6-12 months",
    };
    for (const key of ["imaging_appointment_reminder", "imaging_followup_due"]) {
      const template = notificationTemplates[key]!;
      for (const lang of ["en", "hi"] as const) {
        const body = template.render[lang](leaky);
        expect(body).not.toMatch(/\b(CT|MRI|USG|x-?ray|ultrasound|chest|nodule|pulmonary|months)\b/i);
        expect(body.length).toBeGreaterThan(20);
      }
      expect([template.audience, template.class, template.waApprovalStatus]).toEqual(["patient", "transactional", "not_submitted"]);
    }
    const reminder = notificationTemplates.imaging_appointment_reminder!;
    expect(reminder.render.en(leaky)).toContain("X2608310001");
    expect(reminder.render.en(leaky)).toMatch(/tomorrow/);
    expect(reminder.expiresAt(leaky, OCCURRED_AT).toISOString()).toBe("2026-09-01T05:00:00.000Z");
    const due = notificationTemplates.imaging_followup_due!;
    expect(due.render.en(leaky)).toContain("28 Feb 2027");
    expect(due.render.hi(leaky)).toMatch(DEVANAGARI);
    expect(due.expiresAt(leaky, OCCURRED_AT).toISOString()).toBe(new Date(OCCURRED_AT.getTime() + 7 * 86_400_000).toISOString());
  });

  /**
   * ═══ 02 J3 / R-020 — THE LAB NOTICE CARRIES NO CLINICAL CONTENT, AND THIS ASSERTS IT ═══
   *
   * The template interpolates exactly ONE parameter and it is the order number. A body that named
   * the test — never mind the value — would put "HIV" on a lock screen a family shares (E46), and
   * the enqueue site cannot be the only thing standing between a result and a shared telephone.
   */
  it("renders the lab report-ready notice from the order number alone, in both languages", () => {
    const template = notificationTemplates.patient_lab_report_ready!;
    const params = { orderNo: "L2608290007" };
    for (const lang of ["en", "hi"] as const) {
      const body = template.render[lang](params);
      expect(body).toContain("L2608290007");
      /** Nothing clinical: no analyte, no value, no flag, no test name. */
      expect(body).not.toMatch(/haemoglobin|HIV|TSH|mg\/dL|positive|reactive/i);
    }
    expect([template.audience, template.class, template.channels])
      .toEqual(["patient", "transactional", undefined]);
    /** D5 — the expiry is anchored on the EVENT's instant, never on elapsed time since enqueue. */
    expect(template.expiresAt(params, OCCURRED_AT).toISOString())
      .toBe(new Date(OCCURRED_AT.getTime() + 72 * 60 * 60 * 1000).toISOString());
  });

  it("templateByKey returns the registered template", () => {
    expect(templateByKey("patient_welcome")).toBe(notificationTemplates.patient_welcome);
  });

  it("templateByKey throws for a key nothing registers", () => {
    expect(() => templateByKey("no_such_template")).toThrow();
  });

  it("narrows owner_escalation_sms to the sms channel only (D6/fix 11)", () => {
    expect(notificationTemplates.owner_escalation_sms!.channels).toEqual(["sms"]);
  });

  it("leaves channels unset (default ladder) on the other four templates", () => {
    for (const key of [
      "patient_welcome", "appointment_confirmed", "appointment_reminder", "staff_escalation",
      "patient_lab_report_ready", "imaging_report_ready",
    ]) {
      expect(notificationTemplates[key]!.channels).toBeUndefined();
    }
  });

  describe("D9's leg (b) — the honest pin, not a proof", () => {
    it("the SHIPPED catalog contains zero promotional-class templates", () => {
      // This is a PIN, not a discriminating test: with no promotional template registered, this
      // assertion is `[] === []` and would pass even against a broken refusal (§2.49's vacuous
      // class, named explicitly in the plan's D9/N2). The discriminating leg (a) needs a
      // SYNTHETIC promotional template asserted to be REFUSED by `enqueueNotification` — that
      // refusal is T4's (enqueue.ts), not this file's. The test below only proves the registry's
      // *shape* admits such a fixture; it enqueues nothing and asserts no refusal.
      const promotional = Object.values(notificationTemplates).filter((t) => t.class === "promotional");
      expect(promotional).toEqual([]);
    });
  });

  describe("D9's leg (a) — this task's half of the fixture the discriminating test needs (rest is T4's)", () => {
    it("a synthetic promotional template type-checks and is retrievable from a test-local registry", () => {
      // What this test proves: nothing in NotificationTemplate's type, or in a registry/accessor
      // built the same way as the shipped one, prevents a class:"promotional" entry from
      // existing. That is the precondition leg (a) needs — the refusal has to come from
      // `enqueueNotification` reading `.class`, not from the registry structurally being unable
      // to hold one. This test enqueues nothing and asserts no refusal; it only builds the
      // fixture and confirms it is a well-typed, retrievable NotificationTemplate.
      const syntheticPromotional: NotificationTemplate = {
        key: "promo_seasonal_offer",
        version: 1,
        class: "promotional",
        audience: "patient",
        urgency: "routine",
        waApprovalStatus: "not_submitted",
        expiresAt: (_params, occurredAt) => new Date(occurredAt.getTime() + 24 * 60 * 60 * 1000),
        render: {
          en: () => "A seasonal offer at the hospital.",
          hi: () => "अस्पताल में एक मौसमी ऑफ़र।",
        },
      };

      const testLocalRegistry: Record<string, NotificationTemplate> = {
        ...notificationTemplates,
        [syntheticPromotional.key]: syntheticPromotional,
      };
      const testLocalTemplateByKey = (key: string): NotificationTemplate => {
        const template = testLocalRegistry[key];
        if (!template) throw new Error(`no notification template registered for key "${key}"`);
        return template;
      };

      const retrieved = testLocalTemplateByKey("promo_seasonal_offer");
      expect(retrieved.class).toBe("promotional");
      expect(retrieved).toBe(syntheticPromotional);
    });
  });

  describe("hi renders contain Devanagari, for every PATIENT template (flag ②)", () => {
    const patientFixtures: Record<string, Record<string, unknown>> = {
      patient_welcome: { uhid: "HMS-00000001-5" },
      appointment_confirmed: { serviceDate: "2026-08-22", slotStart: "2026-08-22T05:00:00.000Z" },
      appointment_reminder: { serviceDate: "2026-08-22", slotStart: "2026-08-22T05:00:00.000Z" },
    };

    for (const [key, params] of Object.entries(patientFixtures)) {
      it(`${key}'s hi render contains Devanagari`, () => {
        const template = notificationTemplates[key]!;
        expect(template.audience).toBe("patient");
        const rendered = template.render.hi(params);
        expect(rendered).toMatch(DEVANAGARI);
      });
    }
  });

  describe("expiresAt anchors per D8's table", () => {
    it("patient_welcome dies 24h after occurredAt", () => {
      const expiresAt = notificationTemplates.patient_welcome!.expiresAt({ uhid: "HMS-1" }, OCCURRED_AT);
      expect(expiresAt).toEqual(new Date(OCCURRED_AT.getTime() + 24 * 60 * 60 * 1000));
    });

    it("appointment_confirmed dies at slotStart, not relative to occurredAt", () => {
      const slotStart = "2026-08-25T09:00:00.000Z";
      const expiresAt = notificationTemplates.appointment_confirmed!.expiresAt(
        { serviceDate: "2026-08-25", slotStart },
        OCCURRED_AT,
      );
      expect(expiresAt).toEqual(new Date(slotStart));
    });

    it("appointment_reminder dies at slotStart, same anchor as the confirmation", () => {
      const slotStart = "2026-08-25T09:00:00.000Z";
      const expiresAt = notificationTemplates.appointment_reminder!.expiresAt(
        { serviceDate: "2026-08-25", slotStart },
        OCCURRED_AT,
      );
      expect(expiresAt).toEqual(new Date(slotStart));
    });

    it("staff_escalation dies 4h after occurredAt", () => {
      const params = { defKey: "opd_wait", state: "waiting", rung: 0, role: "duty_manager" };
      const expiresAt = notificationTemplates.staff_escalation!.expiresAt(params, OCCURRED_AT);
      expect(expiresAt).toEqual(new Date(OCCURRED_AT.getTime() + 4 * 60 * 60 * 1000));
    });

    it("owner_escalation_sms dies 4h after occurredAt, same anchor as staff_escalation", () => {
      const params = { defKey: "opd_wait", state: "waiting", rung: 2, role: "owner" };
      const expiresAt = notificationTemplates.owner_escalation_sms!.expiresAt(params, OCCURRED_AT);
      expect(expiresAt).toEqual(new Date(OCCURRED_AT.getTime() + 4 * 60 * 60 * 1000));
    });
  });
});
