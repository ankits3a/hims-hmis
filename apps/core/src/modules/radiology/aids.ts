import { and, eq } from "drizzle-orm";
import { appendEvent } from "../../kernel/events/append";
import { IMAGING_PERSONAL_AIDS, imagingPersonalAids } from "../../kernel/db/schema/radiology";
import { automationEnabled } from "./switches";
import { RadiologyError } from "./errors";
import { imagingPersonalAidSwitched } from "./events";
import type { ImagingPersonalAid } from "../../kernel/db/schema/radiology";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * ═══ #1108 — THE AIDS ONE PERSON CAN HIDE FOR THEMSELVES ═══
 *
 * The department's switch (`automation.ts`, `imaging_automation_settings`) decides whether an aid exists at
 * all; a person can then hide the protocol suggestion or the follow-up prompt for themselves
 * (`imaging_personal_aids`, a row = hidden). Effective visibility = department ON and NOT hidden by me —
 * a personal row never turns on an aid the department switched off.
 *
 * DECIDED: the readiness forecast is a department switch only (a doctor who mutes it alone leaves a patient
 * to arrive fasting and be turned away), so a personal request for it — or for anything outside the list —
 * is refused. No reason is asked: a hide changes nothing for anyone else. Each change appends
 * `imaging.personal_aid_switched` naming who; a change that changes nothing writes nothing.
 */

/** Where the aid stands for one viewer. Department OFF is named first: it is the reason that wins. */
export type AidState = "on" | "off_department" | "hidden_for_me";

export function isPersonalAid(aid: string): aid is ImagingPersonalAid {
  return (IMAGING_PERSONAL_AIDS as readonly string[]).includes(aid);
}

async function hiddenFor(exec: Db | Tx, userId: string, aid: ImagingPersonalAid): Promise<boolean> {
  const rows = await (exec as Db).select({ aid: imagingPersonalAids.aid }).from(imagingPersonalAids)
    .where(and(eq(imagingPersonalAids.userId, userId), eq(imagingPersonalAids.aid, aid)));
  return rows.length > 0;
}

/** The aid for `actor`: off for the department, hidden by them, or on. A system actor has no personal rows. */
export async function aidState(exec: Db | Tx, actor: Actor, aid: ImagingPersonalAid): Promise<AidState> {
  if (!(await automationEnabled(exec, aid))) return "off_department";
  if (actor.type === "user" && (await hiddenFor(exec, actor.id, aid))) return "hidden_for_me";
  return "on";
}

export type PersonalAid = { aid: ImagingPersonalAid; department: boolean; hiddenForMe: boolean; visible: boolean };

/** `GET /radiology/me/aids` — each personal aid, in a fixed order: the department's switch, my hide, the result. */
export async function personalAids(db: Db, actor: Actor): Promise<{ aids: PersonalAid[] }> {
  const aids: PersonalAid[] = [];
  for (const aid of IMAGING_PERSONAL_AIDS) {
    const department = await automationEnabled(db, aid);
    const hiddenForMe = actor.type === "user" && (await hiddenFor(db, actor.id, aid));
    aids.push({ aid, department, hiddenForMe, visible: department && !hiddenForMe });
  }
  return { aids };
}

/** `PUT /radiology/me/aids/:aid` — hide an aid for me, or show it again (delete my row). */
export async function setPersonalAid(
  tx: Tx, actor: Actor, input: { aid: string; hidden: boolean; now?: Date },
): Promise<{ aid: ImagingPersonalAid; hidden: boolean; changed: boolean }> {
  if (actor.type !== "user") throw new RadiologyError("user_actor_required", "an aid is hidden by a person, for themselves");
  if (!isPersonalAid(input.aid)) {
    throw new RadiologyError(
      "evidence_invalid",
      `"${input.aid}" cannot be hidden for one person — only ${IMAGING_PERSONAL_AIDS.join(" and ")} can`,
      { aid: input.aid },
    );
  }
  const aid = input.aid;
  const now = input.now ?? new Date();
  const changed = input.hidden
    ? (await tx.insert(imagingPersonalAids).values({ userId: actor.id, aid, hiddenAt: now })
      .onConflictDoNothing().returning({ aid: imagingPersonalAids.aid })).length > 0
    : (await tx.delete(imagingPersonalAids)
      .where(and(eq(imagingPersonalAids.userId, actor.id), eq(imagingPersonalAids.aid, aid)))
      .returning({ aid: imagingPersonalAids.aid })).length > 0;
  if (changed) {
    await appendEvent(tx, imagingPersonalAidSwitched.make({ actor, occurredAt: now, payload: { aid, hidden: input.hidden } }));
  }
  return { aid, hidden: input.hidden, changed };
}
