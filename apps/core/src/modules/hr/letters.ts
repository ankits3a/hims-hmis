import { and, desc, eq, inArray, isNull, like, sql } from "drizzle-orm";
import { HR_LEAVE_KIND_NAMES, HR_LETTER_CODES, HR_LETTER_NAMES, newId } from "@hmis/contracts";
import { hrLetters, hrStaff, orgDepartments, users } from "../../kernel/db/schema";
import { appendEvent } from "../../kernel/events/append";
import { CREST_PNG_DATA_URI } from "../../kernel/printing/crest";
import { HOSPITAL, esc } from "../../kernel/printing/document-kit";
import { HrError } from "./errors";
import { hrLetterIssued } from "./events";
import { allRules, ruleFor } from "./leave";
import { jobsForReading } from "./staff";
import type {
  Actor, HrEmploymentType, HrLeaveKind, HrLetterDocument, HrLetterFields, HrLetterFormat, HrLetterIssueBody, HrLetterIssueReply, HrLetterKind,
  HrLetterRow,
} from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { LeaveRule } from "./leave";

/**
 * HR-5 (#1183) — HR LETTERS FROM THE STAFF RECORD, WITH A NUMBERED REGISTER.
 *
 * {@link issueLetter} reads the record and the job in force, checks the kind may be issued, freezes
 * everything the letter prints into `fields`, takes the next number for the kind and year under a
 * per-kind advisory lock, marks the person's earlier letter of that kind superseded, and writes one
 * `hr.letter_issued` (number, kind, ids — never the pay). {@link renderLetter} draws the letter from the
 * snapshot alone, so a letter reprinted next year reads as it did on the day it was issued.
 *
 * Relieving letters and experience certificates never print why a person left: the snapshot has no
 * field for it, and the wording below states only dates, post and department.
 */

/** The title printed under the issuing login's name (DECIDED: the HR head signs every letter). */
export const LETTER_SIGNATORY_TITLE = "HR Head";
export const WORKING_HOURS = "8 hours a day, 48 hours a week, with a weekly off";

const EMPLOYMENT_WORDS: Record<HrEmploymentType, string> = {
  permanent: "Permanent", fixed_term: "Fixed-term contract", resident: "Resident", intern: "Intern",
  guest_consultant: "Guest consultant", outsourced: "Outsourced", to_confirm: "To be confirmed",
};

/** Notice period by category (DECIDED, policy section 15). Outsourced and to-confirm get no appointment letter. */
const NOTICE: Partial<Record<HrEmploymentType, string>> = {
  permanent: "30 days", fixed_term: "15 days", resident: "as per the residency or internship terms",
  intern: "as per the residency or internship terms", guest_consultant: "as per the engagement letter",
};

const GRADE_WORDS: Record<string, string> = {
  professor: "Professor", associate_professor: "Associate Professor", assistant_professor: "Assistant Professor",
  senior_resident: "Senior Resident", jr1: "Junior Resident (1st year)", jr2: "Junior Resident (2nd year)",
  jr3: "Junior Resident (3rd year)", intern: "Intern", medical_officer: "Medical Officer",
  nursing_superintendent: "Nursing Superintendent", ward_sister: "Ward Sister", staff_nurse: "Staff Nurse",
  technician: "Technician", pharmacist: "Pharmacist", admin: "Administration", support: "Support staff",
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
/** `2026-12-10` → `10 December 2026`. A calendar date, so no zone arithmetic. */
export function letterDate(date: string): string {
  return `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]!} ${date.slice(0, 4)}`;
}
const rupees = (n: number): string => `Rs. ${new Intl.NumberFormat("en-IN").format(n)}`;

/** "Earned leave 18 days a year, casual leave 10, sick leave 10" from HR-2's rules for the type on `date`. */
export function leaveSummary(rules: readonly LeaveRule[], type: string, date: string): string {
  const parts = (["EL", "CL", "ML", "academic"] as HrLeaveKind[]).flatMap((k) => {
    const r = ruleFor(rules, type, k, date);
    return r === null ? [] : [{ name: HR_LEAVE_KIND_NAMES[k], days: r.daysPerYear }];
  });
  if (parts.length === 0) return "as per hospital policy";
  return parts.map((p, i) => (i === 0 ? `${p.name} ${p.days} days a year` : `${p.name.toLowerCase()} ${p.days}`)).join(", ");
}

const LEAVING: readonly string[] = ["on_notice", "left"];

/** ISSUE: one register row, one number, one event. The earlier letter of the same kind is superseded. */
export async function issueLetter(tx: Tx, actor: Actor, staffId: string, body: HrLetterIssueBody, today: string): Promise<HrLetterIssueReply> {
  const staff = (await tx.select().from(hrStaff).where(eq(hrStaff.id, staffId)).for("update"))[0];
  if (staff === undefined) throw new HrError("staff_not_found");
  const kind = body.kind;
  if (kind === "appointment" && body.monthlyGross === undefined) throw new HrError("monthly_gross_required");
  if (kind !== "appointment" && body.monthlyGross !== undefined) throw new HrError("monthly_gross_not_for_kind");
  if (kind === "confirmation" && staff.confirmedOn === null) throw new HrError("not_confirmed");
  const leaving = kind === "relieving" || kind === "experience";
  if (leaving && (!LEAVING.includes(staff.lifecycle) || staff.lastWorkingDay === null)) throw new HrError("not_leaving");

  // The job the letter speaks of: on the last working day for a leaver, else the one in force today (or the one joined into).
  const asOf = leaving ? staff.lastWorkingDay! : today;
  const job = (await jobsForReading(tx, [staffId], asOf)).get(staffId);
  const type = (job?.employmentType ?? "to_confirm") as HrEmploymentType;
  if (kind === "appointment" && NOTICE[type] === undefined) throw new HrError("letter_not_for_type", { employmentType: type });

  const dept = job?.departmentId
    ? (await tx.select({ name: orgDepartments.name }).from(orgDepartments).where(eq(orgDepartments.id, job.departmentId)))[0]?.name ?? null
    : null;
  const issuer = (await tx.select({ name: users.fullName }).from(users).where(eq(users.id, actor.id)))[0]?.name ?? "Human Resources";
  const appointment = kind === "appointment";
  const fields: HrLetterFields = {
    letterDate: leaving ? staff.lastWorkingDay! : today,
    fullName: staff.fullName,
    staffCode: staff.staffCode,
    designation: job?.designation ?? null,
    grade: job?.grade ? GRADE_WORDS[job.grade] ?? job.grade : null,
    departmentName: dept,
    employmentType: EMPLOYMENT_WORDS[type],
    joiningDate: staff.joiningDate,
    probationEndsOn: appointment ? staff.probationEndsOn : null,
    contractEndsOn: appointment && type === "fixed_term" ? staff.contractEndsOn : null,
    confirmedOn: kind === "confirmation" ? staff.confirmedOn : null,
    lastWorkingDay: leaving ? staff.lastWorkingDay : null,
    workingHours: appointment ? WORKING_HOURS : null,
    leaveSummary: appointment ? leaveSummary(await allRules(tx), type, today) : null,
    noticePeriod: appointment ? NOTICE[type]! : null,
    placeOfWork: appointment ? (dept === null ? "The hospital" : `${dept}, the hospital`) : null,
    monthlyGross: appointment ? body.monthlyGross! : null,
    signatory: { name: issuer, title: LETTER_SIGNATORY_TITLE },
  };

  // The number: per kind per IST year. One lock per kind serialises the sequence and the superseding.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`hr_letters:${kind}`}))`);
  const prefix = `HR/${HR_LETTER_CODES[kind]}/${today.slice(0, 4)}/`;
  const [{ last }] = await tx.select({ last: sql<number>`coalesce(max(split_part(${hrLetters.number}, '/', 4)::int), 0)::int` })
    .from(hrLetters).where(like(hrLetters.number, `${prefix}%`)) as [{ last: number }];
  const number = `${prefix}${String(Number(last) + 1).padStart(4, "0")}`;
  const earlier = await tx.select({ id: hrLetters.id }).from(hrLetters)
    .where(and(eq(hrLetters.hrStaffId, staffId), eq(hrLetters.kind, kind), isNull(hrLetters.supersededBy)));

  const id = newId();
  await tx.insert(hrLetters).values({ id, number, kind, hrStaffId: staffId, issuedOn: today, issuedBy: actor.id, fields });
  if (earlier.length > 0) {
    await tx.update(hrLetters).set({ supersededBy: id }).where(inArray(hrLetters.id, earlier.map((e) => e.id)));
  }
  await appendEvent(tx, hrLetterIssued.make({ actor, payload: { staffId, letterId: id, number, kind, supersedes: earlier[0]?.id ?? null } }));
  return { id, number };
}

/** THE REGISTER for one person, newest first. `withFields` only for `hr.staff.manage` (the pay figure). */
export async function lettersOf(db: Db | Tx, staffId: string, withFields: boolean): Promise<HrLetterRow[]> {
  const s = await (db as Db).select({ id: hrStaff.id }).from(hrStaff).where(eq(hrStaff.id, staffId));
  if (s.length === 0) throw new HrError("staff_not_found");
  const rows = await (db as Db).select({ letter: hrLetters, issuer: users.fullName }).from(hrLetters)
    .leftJoin(users, eq(users.id, hrLetters.issuedBy))
    .where(eq(hrLetters.hrStaffId, staffId)).orderBy(desc(hrLetters.createdAt), desc(hrLetters.number));
  return rows.map(({ letter: l, issuer }) => ({
    id: l.id, number: l.number, kind: l.kind as HrLetterKind, issuedOn: l.issuedOn,
    issuedBy: issuer === null ? null : { userId: l.issuedBy, name: issuer },
    supersededBy: l.supersededBy,
    ...(withFields ? { fields: l.fields as HrLetterFields } : {}),
  }));
}

/** THE LETTER, drawn from its register row's snapshot. */
export async function renderLetter(db: Db | Tx, letterId: string, format: HrLetterFormat): Promise<HrLetterDocument> {
  const row = (await (db as Db).select().from(hrLetters).where(eq(hrLetters.id, letterId)))[0];
  if (row === undefined) throw new HrError("letter_not_found");
  return { ...letterHtml(row.kind as HrLetterKind, row.number, row.fields as HrLetterFields), format };
}

// ─────────────────────────────────────────── the paper ───────────────────────────────────────────

const CSS = `
  @page { size: A4 portrait; margin: 18mm 20mm 20mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { font-family: "Noto Serif", Georgia, "Times New Roman", serif; font-size: 12.5px; line-height: 19px; color: #000;
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .num { font-variant-numeric: tabular-nums; }
  .hd { display: flex; gap: 16px; align-items: center; }
  .hd .crest img { width: 64px; height: auto; display: block; }
  .hd .nm { font-size: 18px; font-weight: 700; line-height: 23px; }
  .hd .ad { font-size: 10.5px; color: #333; margin-top: 2px; font-family: "Noto Sans", Helvetica, Arial, sans-serif; }
  .rule { height: 1px; background: #000; margin: 10px 0 14px; }
  .meta { display: flex; justify-content: space-between; margin-bottom: 16px; }
  .to { margin-bottom: 14px; }
  .subj { font-weight: 700; margin: 0 0 12px; }
  h1 { font-size: 15px; text-align: center; letter-spacing: .08em; text-transform: uppercase; margin: 6px 0 16px; }
  p { margin: 0 0 10px; text-align: justify; }
  table.terms { width: 100%; border-collapse: collapse; margin: 6px 0 12px; }
  table.terms td { border: 1px solid #888; padding: 5px 8px; vertical-align: top; }
  table.terms td.lb { width: 34%; font-weight: 600; background: #f4f4f4; }
  .sig { margin-top: 34px; break-inside: avoid; page-break-inside: avoid; }
  .sig .nm { font-weight: 700; margin-top: 36px; }
  .ack { margin-top: 30px; border-top: 1px dashed #000; padding-top: 10px; break-inside: avoid; page-break-inside: avoid; }
  .ack h2 { font-size: 12.5px; letter-spacing: .08em; text-transform: uppercase; margin: 0 0 8px; }
  .ack .line { display: flex; gap: 24px; margin-top: 30px; }
  .ack .line div { flex: 1; border-top: 1px solid #555; padding-top: 3px; font-size: 11px; }
`;

const dash = (v: string | null): string => esc(v ?? "—");

function terms(f: HrLetterFields): string {
  const rows: [string, string][] = [
    ["Designation", dash(f.designation)],
    ...(f.grade === null ? [] : [["Grade", esc(f.grade)] as [string, string]]),
    ["Department", dash(f.departmentName)],
    ["Employment type", esc(f.employmentType)],
    ["Date of joining", esc(letterDate(f.joiningDate))],
    ["Probation", f.probationEndsOn === null ? "None" : `Until ${esc(letterDate(f.probationEndsOn))}`],
    ...(f.contractEndsOn === null ? [] : [["Contract ends on", esc(letterDate(f.contractEndsOn))] as [string, string]]),
    ["Place of work", dash(f.placeOfWork)],
    ["Working hours", dash(f.workingHours)],
    ["Leave", dash(f.leaveSummary)],
    ["Notice period", f.noticePeriod === null ? "—" : `${esc(f.noticePeriod)}${/^\d/.test(f.noticePeriod) ? ", on either side" : ""}`],
    ["Monthly gross pay", f.monthlyGross === null ? "—" : `<span class="num">${esc(rupees(f.monthlyGross))}</span>`],
  ];
  return `<table class="terms">${rows.map(([k, v]) => `<tr><td class="lb">${esc(k)}</td><td>${v}</td></tr>`).join("")}</table>`;
}

function bodyOf(kind: HrLetterKind, f: HrLetterFields): string {
  const name = esc(f.fullName);
  const post = dash(f.designation);
  const dept = f.departmentName === null ? "" : ` in the Department of ${esc(f.departmentName)}`;
  const joined = esc(letterDate(f.joiningDate));
  const to = `<div class="to">To,<br>${name}<br>Staff code: <span class="num">${esc(f.staffCode)}</span></div>`;
  switch (kind) {
    case "appointment":
      return `${to}
        <div class="subj">Subject: Letter of appointment</div>
        <p>Dear ${name},</p>
        <p>We are pleased to appoint you to the post of ${post}${dept} at ${HOSPITAL.nameTitleCase}, on the following terms.</p>
        ${terms(f)}
        <p>Your other terms of service are governed by the hospital's HR policy and service rules in force from time to time.
        Please sign the acknowledgement below and return a copy of this letter to the HR department as your acceptance of these terms.</p>`;
    case "confirmation":
      return `${to}
        <div class="subj">Subject: Confirmation of probation</div>
        <p>Dear ${name},</p>
        <p>Further to your appointment as ${post}${dept} from ${joined}, we are pleased to inform you that you have
        completed your probation satisfactorily, and your services are confirmed with effect from
        ${esc(letterDate(f.confirmedOn ?? f.letterDate))}.</p>
        <p>All other terms of your appointment remain unchanged.</p>`;
    case "relieving":
      return `${to}
        <div class="subj">Subject: Relieving letter</div>
        <p>Dear ${name},</p>
        <p>This is to confirm that you worked with ${HOSPITAL.nameTitleCase} as ${post}${dept} from ${joined} to
        ${esc(letterDate(f.lastWorkingDay ?? f.letterDate))}, and that you are relieved from the services of the hospital at the close of
        working hours on ${esc(letterDate(f.lastWorkingDay ?? f.letterDate))}.</p>
        <p>We thank you for your service and wish you every success in the future.</p>`;
    case "experience":
      return `<h1>Experience certificate</h1>
        <p><b>To whom it may concern</b></p>
        <p>This is to certify that ${name} (staff code <span class="num">${esc(f.staffCode)}</span>) worked with
        ${HOSPITAL.nameTitleCase} as ${post}${dept} from ${joined} to ${esc(letterDate(f.lastWorkingDay ?? f.letterDate))}.</p>
        <p>We wish ${name} every success in the future.</p>`;
  }
}

/** The letter's HTML, from the snapshot. Pure: no clock, no database. */
export function letterHtml(kind: HrLetterKind, number: string, f: HrLetterFields): Omit<HrLetterDocument, "format"> {
  const ack = kind !== "appointment" ? "" : `
    <div class="ack">
      <h2>Acknowledgement</h2>
      <p>I have read and understood the terms of this appointment and accept them.</p>
      <div class="line"><div>Signature of the employee</div><div>Name: ${esc(f.fullName)}</div><div>Date</div></div>
    </div>`;
  const body = `
    <div class="hd">
      <div class="crest"><img src="${CREST_PNG_DATA_URI}" alt="${HOSPITAL.nameTitleCase}"></div>
      <div>
        <div class="nm">${HOSPITAL.nameTitleCase}</div>
        <div class="ad">${HOSPITAL.address} · ${HOSPITAL.contact}</div>
      </div>
    </div>
    <div class="rule"></div>
    <div class="meta"><div>Ref: <span class="num">${esc(number)}</span></div><div>Date: <span class="num">${esc(letterDate(f.letterDate))}</span></div></div>
    ${bodyOf(kind, f)}
    <div class="sig">
      <div>Yours sincerely,</div>
      <div>For ${HOSPITAL.nameTitleCase}</div>
      <div class="nm">${esc(f.signatory.name)}</div>
      <div>${esc(f.signatory.title)}</div>
    </div>
    ${ack}`;
  const title = `${HR_LETTER_NAMES[kind]} ${number}`;
  return {
    title,
    page: { widthMm: 210, heightMm: 297 },
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`,
  };
}
