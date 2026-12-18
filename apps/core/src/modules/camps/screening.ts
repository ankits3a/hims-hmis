import { newId } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import { withTx } from "../../kernel/db/client";
import { appendEvent } from "../../kernel/events/append";
import { campScreenings } from "../../kernel/db/schema";
import { requireCampPermission } from "./access";
import { CampError } from "./errors";
import { campScreeningRecorded } from "./events";
import { registrationOrThrow } from "./registration";
import type { Db } from "../../kernel/db/client";

/**
 * D4 — the camp screening: BP, random sugar, Hb, SpO2, height and weight (BMI), and vision.
 *
 * THE RISK FLAGS (DECIDED, standard screening thresholds; spec §Decisions). A high-risk flag puts the
 * patient on the coordinator's "call within 2 hours" list; the others print on the card and steer
 * the advice. None of them is a diagnosis, and the card says "screening", never more.
 *
 *   bp_high      systolic ≥ 180 or diastolic ≥ 110        HIGH RISK (hypertensive urgency range)
 *   bp_raised    systolic ≥ 140 or diastolic ≥ 90
 *   sugar_high   random sugar ≥ 300 mg/dL                  HIGH RISK
 *   sugar_low    random sugar < 70 mg/dL                   HIGH RISK
 *   sugar_raised random sugar ≥ 200 mg/dL
 *   hb_severe    Hb < 7 g/dL                               HIGH RISK (severe anaemia)
 *   hb_low       Hb < 11 g/dL
 *   spo2_low     SpO2 < 92 %                               HIGH RISK
 *   bmi_high     BMI ≥ 30
 *   bmi_low      BMI < 18.5
 *   vision_low   either eye worse than 6/18
 */
export type ScreeningInput = {
  bpSystolic?: number | null;
  bpDiastolic?: number | null;
  sugarMgdl?: number | null;
  hbGdl?: number | null;
  spo2?: number | null;
  heightCm?: number | null;
  weightKg?: number | null;
  visionLeft?: string | null;
  visionRight?: string | null;
};

export const HIGH_RISK_FLAGS = ["bp_high", "sugar_high", "sugar_low", "hb_severe", "spo2_low"] as const;

/** Snellen `6/x` → x (the larger, the worse); anything else → null. */
function snellenDenominator(v: string | null | undefined): number | null {
  const m = /^\s*6\s*\/\s*(\d{1,3})\s*$/.exec(v ?? "");
  return m === null ? null : Number(m[1]);
}

export function bmiOf(heightCm: number | null | undefined, weightKg: number | null | undefined): number | null {
  if (heightCm == null || weightKg == null || heightCm <= 0) return null;
  const m = heightCm / 100;
  return Math.round((weightKg / (m * m)) * 10) / 10;
}

export function riskFlags(s: ScreeningInput): { flags: string[]; highRisk: boolean } {
  const flags: string[] = [];
  const sys = s.bpSystolic ?? null;
  const dia = s.bpDiastolic ?? null;
  if ((sys !== null && sys >= 180) || (dia !== null && dia >= 110)) flags.push("bp_high");
  else if ((sys !== null && sys >= 140) || (dia !== null && dia >= 90)) flags.push("bp_raised");
  const sugar = s.sugarMgdl ?? null;
  if (sugar !== null) {
    if (sugar >= 300) flags.push("sugar_high");
    else if (sugar < 70) flags.push("sugar_low");
    else if (sugar >= 200) flags.push("sugar_raised");
  }
  const hb = s.hbGdl ?? null;
  if (hb !== null) {
    if (hb < 7) flags.push("hb_severe");
    else if (hb < 11) flags.push("hb_low");
  }
  if (s.spo2 != null && s.spo2 < 92) flags.push("spo2_low");
  const bmi = bmiOf(s.heightCm, s.weightKg);
  if (bmi !== null) {
    if (bmi >= 30) flags.push("bmi_high");
    else if (bmi < 18.5) flags.push("bmi_low");
  }
  const worst = Math.max(snellenDenominator(s.visionLeft) ?? 0, snellenDenominator(s.visionRight) ?? 0);
  if (worst > 18) flags.push("vision_low");
  return { flags, highRisk: flags.some((f) => (HIGH_RISK_FLAGS as readonly string[]).includes(f)) };
}

function validate(s: ScreeningInput): void {
  const range = (v: number | null | undefined, lo: number, hi: number, what: string) => {
    if (v == null) return;
    if (!Number.isFinite(v) || v < lo || v > hi) throw new CampError("invalid_screening", `${what} must be ${lo}–${hi}`);
  };
  range(s.bpSystolic, 50, 300, "systolic BP");
  range(s.bpDiastolic, 20, 200, "diastolic BP");
  range(s.sugarMgdl, 10, 900, "blood sugar");
  range(s.hbGdl, 2, 25, "Hb");
  range(s.spo2, 50, 100, "SpO2");
  range(s.heightCm, 40, 250, "height");
  range(s.weightKg, 2, 300, "weight");
  for (const [v, what] of [[s.visionLeft, "left eye"], [s.visionRight, "right eye"]] as const) {
    if (v != null && v.trim() !== "" && snellenDenominator(v) === null) {
      throw new CampError("invalid_screening", `${what} vision is written 6/x, e.g. 6/12`);
    }
  }
}

export type CampScreeningRow = typeof campScreenings.$inferSelect;

/** Records (or corrects) the screening of one registration and returns the verdict the staff see. */
export async function recordScreening(
  db: Db, actor: Actor, registrationId: string, input: ScreeningInput, now: Date = new Date(),
): Promise<{ screening: CampScreeningRow; flags: string[]; highRisk: boolean }> {
  await requireCampPermission(db, actor, "camps.register");
  validate(input);
  const { flags, highRisk } = riskFlags(input);
  const blank = (v: string | null | undefined) => (v == null || v.trim() === "" ? null : v.trim());
  return withTx(db, async (tx) => {
    const reg = await registrationOrThrow(tx, registrationId);
    const values = {
      bpSystolic: input.bpSystolic ?? null, bpDiastolic: input.bpDiastolic ?? null, sugarMgdl: input.sugarMgdl ?? null,
      hbGdl: input.hbGdl ?? null, spo2: input.spo2 ?? null, heightCm: input.heightCm ?? null, weightKg: input.weightKg ?? null,
      bmi: bmiOf(input.heightCm, input.weightKg), visionLeft: blank(input.visionLeft), visionRight: blank(input.visionRight),
      flags, highRisk, recordedBy: actor.id, recordedAt: now,
    };
    const [row] = await tx.insert(campScreenings).values({ id: newId(), registrationId: reg.id, ...values })
      .onConflictDoUpdate({ target: campScreenings.registrationId, set: values })
      .returning();
    await appendEvent(tx, campScreeningRecorded.make({
      actor, occurredAt: now, patientId: reg.patientId, payload: { registrationId: reg.id, highRisk, flags },
    }));
    return { screening: row!, flags, highRisk };
  });
}

/** The words for a flag, on the card and the screens. */
export const FLAG_WORDS: Record<string, string> = {
  bp_high: "BP very high", bp_raised: "BP raised", sugar_high: "Sugar very high", sugar_low: "Sugar low",
  sugar_raised: "Sugar raised", hb_severe: "Severe anaemia", hb_low: "Anaemia", spo2_low: "Oxygen low",
  bmi_high: "Overweight (BMI)", bmi_low: "Underweight (BMI)", vision_low: "Vision weak",
};
