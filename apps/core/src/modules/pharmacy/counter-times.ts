import { inArray, sql } from "drizzle-orm";
import { PACE_GROUP_ITEMS_FLOOR, PACE_GROUP_PEOPLE_FLOOR, PACE_OWN_FLOOR } from "@hmis/contracts";
import { hasPermission } from "../../kernel/auth/permissions";
import { users } from "../../kernel/db/schema";
import { teamOf } from "../../kernel/desk/home.controller";
import { EMPTY_TIMING, METRICS_MAX_DAYS, STATS, istRange, num, rowsOf, timing } from "../../kernel/report/metrics";
import { PharmacyError } from "./errors";
import { REPORTS_READ, reportRange, reportToday } from "./report-range";
import type { SQL } from "drizzle-orm";
import type { MetricsRow, MetricsTiming } from "../../kernel/report/metrics";
import type { ReportInput } from "./sales-register";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * ═══ COUNTER TIMES (#1071, spec docs/specs/1071-pharmacy-dispense-turnaround.md, owner APPROVED 2026-11-29) ═══
 *
 * How long each step of the OPD dispense counter takes, read from the stamps every step already writes on
 * `pharmacy_dispenses` — no new column, no new table:
 *
 *   wait      received (`created_at`) → claimed     "Waiting for the counter": includes the walk from the doctor's room
 *   verify    claimed → verified                     the pharmacist's check
 *   pick      verified → picked                      the shelf
 *   bill      picked → billed                        paying, and any discount approval; its person is the invoice's issuer
 *   handOver  billed → handed over
 *   counter   claimed → handed over                  the counter's own time
 *
 * Median, 90th percentile and n per step (`kernel/report/metrics.ts` `STATS` / `timing`, the Hospital numbers style),
 * over the range, by IST day and by IST hour of the ticket's arrival, for at most 92 days (`METRICS_MAX_DAYS`).
 *
 *   · LEFT OUT, AND COUNTED: a cancelled ticket (every step of it), and any single step over 8 hours (a ticket carried
 *     across days); the ticket's other steps stay in. `leftOut.overEightHours` counts TICKETS with such a step.
 *   · BALANCE TICKETS ("rest tomorrow", `balance_of` set) are shown apart (`balance`) and are in no other figure.
 *   · Quick desk tickets stay in: their short steps are real.
 *
 * WHO SEES WHAT (decisions 0042 and 0079):
 *   · everybody who may read it sees their OWN figure (`mine`, ≥ 10 tickets of that step, else "—") beside the
 *     pharmacy's anonymous AVERAGE (`average`, ≥ 3 people AND ≥ 30 tickets of that step, else "—"). The average
 *     carries no n and no headcount: own + group + count would solve for a colleague in a group of two.
 *   · the office (`pharmacy.reports.read`) sees the pharmacy's figures: range, days, hours, balance, left out, and the
 *     slowest 20 tickets (P-number, token and step minutes — never a patient's name, UHID or id, and never a person).
 *     A counter-only reader (`pharmacy.dispense.read`) gets `mine` and `average` and nothing else.
 *   · each PERSON's row: for a holder of `staff.reports.read` (the owner: "a holder may read ANY active user's
 *     figures", `kernel/desk/manifest.ts`) every person; for a supervisor (`teamOf` — the pharmacy in-charge's team is
 *     the pharmacy roles, `TEAM_ROLES`) their own people and themselves; for anybody else, null. By name, never ranked.
 */

export const COUNTER_STEPS = ["wait", "verify", "pick", "bill", "handOver", "counter"] as const;
export type CounterStep = (typeof COUNTER_STEPS)[number];
/** A step longer than this is a ticket carried across days, not a time at the counter. */
export const STEP_CAP_MINUTES = 8 * 60;
export const SLOWEST_TICKETS = 20;
const COUNTER_READ = "pharmacy.dispense.read";
const STAFF_FIGURES = "staff.reports.read";
const DAY_MS = 86_400_000;

export type StepTimes = Record<CounterStep, MetricsTiming>;
export type OwnStep = { n: number; enough: boolean; medianMin: number | null; p90Min: number | null };
export type AverageStep = { enough: boolean; medianMin: number | null; p90Min: number | null };
export type SlowTicket = {
  dispenseId: string;
  dispenseNo: string | null;
  /** The visit's OPD token (the counter's `T-14`), or null. */
  token: number | null;
  day: string;
  receivedAt: string;
  minutes: Record<CounterStep, number | null>;
};
export type CounterTimes = {
  from: string;
  to: string;
  preset: string;
  view: "office" | "own";
  mine: Record<CounterStep, OwnStep>;
  average: Record<CounterStep, AverageStep>;
  total: { tickets: number; steps: StepTimes } | null;
  days: { day: string; tickets: number; steps: StepTimes }[] | null;
  hours: { hour: number; tickets: number; steps: StepTimes }[] | null;
  balance: { tickets: number; steps: StepTimes } | null;
  leftOut: { cancelled: number; overEightHours: number } | null;
  slowest: SlowTicket[] | null;
  people: { userId: string; name: string; steps: StepTimes }[] | null;
};

const each = <T>(f: (s: CounterStep) => T): Record<CounterStep, T> =>
  Object.fromEntries(COUNTER_STEPS.map((s) => [s, f(s)])) as Record<CounterStep, T>;
const emptySteps = (): StepTimes => each(() => EMPTY_TIMING);
const isStep = (v: unknown): v is CounterStep => (COUNTER_STEPS as readonly unknown[]).includes(v);
const min1 = (v: unknown): number | null => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
const IST_DAY = sql.raw(`to_char(created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`);
const IST_HOUR = sql.raw(`extract(hour from created_at at time zone 'Asia/Kolkata')::int`);

/**
 * `t` — the range's tickets that were not cancelled, with their stamps and the bill's issuer; `s` — one row per
 * (ticket, step) whose two stamps exist; `k` — the steps kept (0 to 8 hours).
 */
function stepsOf(start: Date, end: Date): SQL {
  return sql`
    with t as (
      select d.id, d.dispense_no, d.encounter_id, d.created_at, (d.balance_of is not null) as balance,
             d.claimed_at, d.claimed_by, d.verified_at, d.verified_by, d.picked_at, d.picked_by,
             d.billed_at, i.issued_by as billed_by, d.handed_over_at, d.handed_over_by
      from pharmacy_dispenses d left join invoices i on i.id = d.invoice_id
      where d.created_at >= ${start.toISOString()}::timestamptz and d.created_at < ${end.toISOString()}::timestamptz
        and d.status <> 'cancelled'
    ),
    s as (
      select t.id, t.balance, t.created_at, x.step, x.d, x.person
      from t cross join lateral (values
        ('wait', t.claimed_at - t.created_at, t.claimed_by),
        ('verify', t.verified_at - t.claimed_at, t.verified_by),
        ('pick', t.picked_at - t.verified_at, t.picked_by),
        ('bill', t.billed_at - t.picked_at, t.billed_by),
        ('handOver', t.handed_over_at - t.billed_at, t.handed_over_by),
        ('counter', t.handed_over_at - t.claimed_at, t.handed_over_by)
      ) as x(step, d, person)
      where x.d is not null
    ),
    k as (
      select * from s where d >= interval '0' and d <= make_interval(mins => ${STEP_CAP_MINUTES}::int)
    )`;
}

function stepTimes(rows: readonly MetricsRow[]): StepTimes {
  const out = emptySteps();
  for (const r of rows) if (isStep(r["step"])) out[r["step"]] = timing(r);
  return out;
}

/** The counter's medians over the range, normal tickets only — the Hospital numbers pharmacy tab (#777) reads these. */
export async function counterStepTotals(db: Db, start: Date, end: Date): Promise<StepTimes> {
  return stepTimes(await rowsOf(db, sql`${stepsOf(start, end)} select step, ${STATS} from k where not balance group by step`));
}

/** A range of IST days: an office preset or custom, and never longer than the Hospital numbers' 92 days. */
function counterRange(input: ReportInput, now: Date): { preset: string; from: string; to: string } {
  const range = reportRange(input.preset, reportToday(now), input);
  const days = Math.round((Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / DAY_MS) + 1;
  if (days > METRICS_MAX_DAYS) {
    throw new PharmacyError("invalid_range", `counter times are read at most ${String(METRICS_MAX_DAYS)} days at a time; this range is ${String(days)}`);
  }
  return range;
}

/** Whose rows this reader sees: everybody's, their own people's, or nobody's (null). */
async function peopleOf(db: Db, actor: Actor & { type: "user" }, now: Date): Promise<"all" | Set<string> | null> {
  if (await hasPermission(db, actor.id, STAFF_FIGURES, "hospital")) return "all";
  const team = await teamOf(db, actor.id, now);
  return team.userIds.length === 0 ? null : new Set([...team.userIds, actor.id]);
}

export async function counterTimes(db: Db, actor: Actor, input: ReportInput, now: Date = new Date()): Promise<CounterTimes> {
  if (actor.type !== "user") throw new PharmacyError("permission_denied", `counter times need ${REPORTS_READ} or ${COUNTER_READ}`, { permission: REPORTS_READ });
  const office = await hasPermission(db, actor.id, REPORTS_READ, "hospital");
  if (!office && !(await hasPermission(db, actor.id, COUNTER_READ, "hospital"))) {
    throw new PharmacyError("permission_denied", `counter times need ${REPORTS_READ} or ${COUNTER_READ}`, { permission: REPORTS_READ });
  }
  const range = counterRange(input, now);
  const { start, end } = istRange(range.from, range.to);
  const STEPS = stepsOf(start, end);
  const user = actor as Actor & { type: "user" };

  /* Everybody: their own figure, beside the pharmacy's anonymous average (0079's floors, on the server). */
  const mineRows = await rowsOf(db, sql`${STEPS} select step, ${STATS} from k where not balance and person = ${actor.id} group by step`);
  const avgRows = await rowsOf(db, sql`${STEPS}
    select step, count(distinct person) as people, ${STATS} from k where not balance and person is not null group by step`);
  const mineBy = new Map(mineRows.map((r) => [r["step"], timing(r)] as const));
  const avgBy = new Map(avgRows.map((r) => [r["step"], { people: num(r["people"]), t: timing(r) }] as const));
  const mine = each((s): OwnStep => {
    const t = mineBy.get(s) ?? EMPTY_TIMING;
    const enough = t.n >= PACE_OWN_FLOOR;
    return { n: t.n, enough, medianMin: enough ? t.medianMin : null, p90Min: enough ? t.p90Min : null };
  });
  const average = each((s): AverageStep => {
    const a = avgBy.get(s);
    const enough = a !== undefined && a.people >= PACE_GROUP_PEOPLE_FLOOR && a.t.n >= PACE_GROUP_ITEMS_FLOOR;
    return { enough, medianMin: enough ? a.t.medianMin : null, p90Min: enough ? a.t.p90Min : null };
  });

  /* People: the owner's every person, a supervisor's own people; by name. */
  let people: CounterTimes["people"] = null;
  const whose = await peopleOf(db, user, now);
  if (whose !== null) {
    const rows = (await rowsOf(db, sql`${STEPS}
      select person, step, ${STATS} from k where not balance and person is not null group by person, step`))
      .filter((r) => whose === "all" || whose.has(String(r["person"])));
    const ids = [...new Set(rows.map((r) => String(r["person"])))];
    const names = ids.length === 0 ? [] : await db.select({ id: users.id, fullName: users.fullName }).from(users).where(inArray(users.id, ids));
    const nameOf = new Map(names.map((u) => [u.id, u.fullName] as const));
    people = ids.map((id) => ({ userId: id, name: nameOf.get(id) ?? id, steps: stepTimes(rows.filter((r) => String(r["person"]) === id)) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  const base = { from: range.from, to: range.to, preset: range.preset, mine, average, people };
  if (!office) {
    return { ...base, view: "own", total: null, days: null, hours: null, balance: null, leftOut: null, slowest: null };
  }

  /* The office: the pharmacy's figures over the range, by day and by hour, balance tickets apart, what was left out. */
  const [count] = await rowsOf(db, sql`${STEPS}
    select count(*) filter (where not balance) as normal, count(*) filter (where balance) as balance from t`);
  const total = { tickets: num(count?.["normal"]), steps: stepTimes(await rowsOf(db, sql`${STEPS} select step, ${STATS} from k where not balance group by step`)) };
  const balance = { tickets: num(count?.["balance"]), steps: stepTimes(await rowsOf(db, sql`${STEPS} select step, ${STATS} from k where balance group by step`)) };

  async function grouped<K extends string | number>(key: SQL, as: (v: unknown) => K): Promise<{ key: K; tickets: number; steps: StepTimes }[]> {
    const tickets = await rowsOf(db, sql`${STEPS} select ${key} as g, count(*) as n from t where not balance group by 1 order by 1`);
    const stats = await rowsOf(db, sql`${STEPS} select ${key} as g, step, ${STATS} from k where not balance group by 1, 2`);
    return tickets.map((r) => ({ key: as(r["g"]), tickets: num(r["n"]), steps: stepTimes(stats.filter((x) => x["g"] === r["g"])) }));
  }
  const days = (await grouped(IST_DAY, String)).map((g) => ({ day: g.key, tickets: g.tickets, steps: g.steps }));
  const hours = (await grouped(IST_HOUR, Number)).map((g) => ({ hour: g.key, tickets: g.tickets, steps: g.steps }));

  const [left] = await rowsOf(db, sql`${STEPS}
    select (select count(*) from pharmacy_dispenses c
             where c.created_at >= ${start.toISOString()}::timestamptz and c.created_at < ${end.toISOString()}::timestamptz
               and c.status = 'cancelled') as cancelled,
           (select count(distinct id) from s
             where d < interval '0' or d > make_interval(mins => ${STEP_CAP_MINUTES}::int)) as over`);
  const leftOut = { cancelled: num(left?.["cancelled"]), overEightHours: num(left?.["over"]) };

  /* The slowest tickets by counter time: what was slow, never who, and no patient. */
  const slow = await rowsOf(db, sql`${STEPS}
    select t.id, t.dispense_no, t.created_at,
           to_char(t.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as day,
           (select q.token_no from opd_queue_entries q where q.encounter_id = t.encounter_id order by q.seq desc limit 1) as token,
           extract(epoch from t.claimed_at - t.created_at) / 60 as wait,
           extract(epoch from t.verified_at - t.claimed_at) / 60 as verify,
           extract(epoch from t.picked_at - t.verified_at) / 60 as pick,
           extract(epoch from t.billed_at - t.picked_at) / 60 as bill,
           extract(epoch from t.handed_over_at - t.billed_at) / 60 as hand,
           extract(epoch from k.d) / 60 as counter
    from t join k on k.id = t.id and k.step = 'counter'
    where not t.balance
    order by k.d desc, t.created_at asc
    limit ${SLOWEST_TICKETS}`);
  const slowest: SlowTicket[] = slow.map((r) => ({
    dispenseId: String(r["id"]),
    dispenseNo: r["dispense_no"] === null ? null : String(r["dispense_no"]),
    token: r["token"] === null || r["token"] === undefined ? null : Number(r["token"]),
    day: String(r["day"]),
    receivedAt: new Date(r["created_at"] as string | Date).toISOString(),
    minutes: { wait: min1(r["wait"]), verify: min1(r["verify"]), pick: min1(r["pick"]), bill: min1(r["bill"]), handOver: min1(r["hand"]), counter: min1(r["counter"]) },
  }));

  return { ...base, view: "office", total, days, hours, balance, leftOut, slowest };
}
