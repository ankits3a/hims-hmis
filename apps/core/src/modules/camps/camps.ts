import { asc, desc, eq, inArray } from "drizzle-orm";
import { newId } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import { withTx } from "../../kernel/db/client";
import { appendEvent } from "../../kernel/events/append";
import { CAMP_TEAM_ROLES, CAMP_THEMES, campDoctors, campTeam, camps, opdDoctors } from "../../kernel/db/schema";
import { requireCampPermission } from "./access";
import { CampError } from "./errors";
import { campCreated } from "./events";
import type { CampTeamRole, CampTheme } from "../../kernel/db/schema";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * D1 — an admin creates a camp: the day, the place, the theme, who works it, which OPD doctors consult
 * there, and the pass terms (owner 2026-12-07: valid 15 days; the test discount % is undecided, 0 %).
 */
export type CampRow = typeof camps.$inferSelect;

export type CreateCampInput = {
  title: string;
  /** The IST calendar day, `YYYY-MM-DD`. */
  campDate: string;
  place: string;
  theme: CampTheme;
  team: { userId: string; role: CampTeamRole }[];
  /** OPD doctors (`opd_doctors.id`) who consult at the camp: the hospital slot is booked with them. */
  doctorIds: string[];
  passValidityDays?: number;
  testDiscountPercent?: number;
};

export type CampDetail = {
  camp: CampRow;
  team: { userId: string; role: string }[];
  doctors: { doctorId: string; displayName: string; departmentId: string }[];
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function validate(input: CreateCampInput): void {
  const bad = (why: string) => new CampError("invalid_camp", why);
  if (input.title.trim() === "") throw bad("a camp needs a title");
  if (input.place.trim() === "") throw bad("a camp needs a place");
  if (!DAY_RE.test(input.campDate) || Number.isNaN(Date.parse(`${input.campDate}T00:00:00Z`))) throw bad("the camp date is YYYY-MM-DD");
  if (!(CAMP_THEMES as readonly string[]).includes(input.theme)) throw bad(`unknown theme "${input.theme}"`);
  for (const m of input.team) {
    if (!(CAMP_TEAM_ROLES as readonly string[]).includes(m.role)) throw bad(`unknown team role "${m.role}"`);
  }
  const days = input.passValidityDays ?? 15;
  if (!Number.isInteger(days) || days < 1 || days > 90) throw bad("pass validity is 1 to 90 days");
  const pct = input.testDiscountPercent ?? 0;
  if (!Number.isInteger(pct) || pct < 0 || pct > 100) throw bad("the test discount is 0 to 100 %");
}

export async function createCamp(db: Db, actor: Actor, input: CreateCampInput, now: Date = new Date()): Promise<CampRow> {
  await requireCampPermission(db, actor, "camps.manage");
  validate(input);
  return withTx(db, async (tx) => {
    const doctorIds = [...new Set(input.doctorIds)];
    if (doctorIds.length > 0) {
      const found = await tx.select({ id: opdDoctors.id }).from(opdDoctors).where(inArray(opdDoctors.id, doctorIds));
      if (found.length !== doctorIds.length) throw new CampError("invalid_camp", "a camp doctor is not an OPD doctor");
    }
    const [camp] = await tx.insert(camps).values({
      id: newId(), title: input.title.trim(), campDate: input.campDate, place: input.place.trim(), theme: input.theme,
      passValidityDays: input.passValidityDays ?? 15, testDiscountPercent: input.testDiscountPercent ?? 0,
      createdBy: actor.id, createdAt: now,
    }).returning();
    const team = [...new Map(input.team.map((m) => [`${m.userId}|${m.role}`, m])).values()];
    if (team.length > 0) {
      await tx.insert(campTeam).values(team.map((m) => ({ id: newId(), campId: camp!.id, userId: m.userId, role: m.role })));
    }
    if (doctorIds.length > 0) {
      await tx.insert(campDoctors).values(doctorIds.map((doctorId) => ({ id: newId(), campId: camp!.id, doctorId })));
    }
    await appendEvent(tx, campCreated.make({ actor, occurredAt: now, payload: { campId: camp!.id, campDate: camp!.campDate } }));
    return camp!;
  });
}

/** The camp, or `unknown_camp`. No permission check: callers have made theirs. */
export async function campOrThrow(exec: Db | Tx, campId: string): Promise<CampRow> {
  const [camp] = await exec.select().from(camps).where(eq(camps.id, campId));
  if (camp === undefined) throw new CampError("unknown_camp", `unknown camp ${campId}`);
  return camp;
}

export async function campDoctorsOf(exec: Db | Tx, campId: string): Promise<CampDetail["doctors"]> {
  return exec.select({ doctorId: opdDoctors.id, displayName: opdDoctors.displayName, departmentId: opdDoctors.departmentId })
    .from(campDoctors)
    .innerJoin(opdDoctors, eq(opdDoctors.id, campDoctors.doctorId))
    .where(eq(campDoctors.campId, campId))
    .orderBy(asc(opdDoctors.displayName));
}

export async function getCamp(db: Db, actor: Actor, campId: string): Promise<CampDetail> {
  await requireCampPermission(db, actor, "camps.read");
  const camp = await campOrThrow(db, campId);
  const team = await db.select({ userId: campTeam.userId, role: campTeam.role }).from(campTeam).where(eq(campTeam.campId, campId));
  return { camp, team, doctors: await campDoctorsOf(db, campId) };
}

/** Newest camp first. Two a month: a year is 24 rows, so no paging. */
export async function listCamps(db: Db, actor: Actor): Promise<CampRow[]> {
  await requireCampPermission(db, actor, "camps.read");
  return db.select().from(camps).orderBy(desc(camps.campDate), desc(camps.createdAt)).limit(200);
}
