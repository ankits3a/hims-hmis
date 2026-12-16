import { eq } from "drizzle-orm";
import { IMAGING_AUTOMATION_KINDS, imagingAutomationSettings } from "../../kernel/db/schema/radiology";
import type { ImagingAutomationKind } from "../../kernel/db/schema/radiology";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * #1085 / #1108 — THE DEPARTMENT'S SWITCHES, READ. A leaf (it imports nothing of radiology's), so the
 * booking, the scan-room console and the waiting items can ask it without importing the morning sweep.
 * The write is `automation.ts` `switchAutomation` (a person, a reason, `radiology.definitions.manage`).
 *
 * No row = the default: ON, except `patient_reminders`, OFF until the WhatsApp and SMS templates are
 * approved (ruling 0098 §2). The three #1084 aids (#1108) default ON: they were live before they had a switch.
 */
export const AUTOMATION_DEFAULTS: Readonly<Record<ImagingAutomationKind, boolean>> = {
  no_show_sweep: true,
  patient_reminders: false,
  hod_digest: true,
  register_completeness: true,
  readiness_forecast: true,
  protocol_suggestion: true,
  followup_prompt: true,
};

export function isAutomationKind(kind: string): kind is ImagingAutomationKind {
  return (IMAGING_AUTOMATION_KINDS as readonly string[]).includes(kind);
}

export async function automationEnabled(exec: Db | Tx, kind: ImagingAutomationKind): Promise<boolean> {
  const row = (await (exec as Db).select({ enabled: imagingAutomationSettings.enabled }).from(imagingAutomationSettings)
    .where(eq(imagingAutomationSettings.kind, kind)))[0];
  return row?.enabled ?? AUTOMATION_DEFAULTS[kind];
}
