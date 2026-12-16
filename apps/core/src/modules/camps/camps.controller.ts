import { BadRequestException, Body, Controller, Get, HttpException, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { CONFIG, DB } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { CAMP_CALL_OUTCOMES, CAMP_TEAM_ROLES, CAMP_THEMES, opdDoctors, users } from "../../kernel/db/schema";
import { listStores } from "../materials";
import { availableSlots, OpdError, visitPassesByPhone, visitPassStanding } from "../opd";
import { createCamp, getCamp, listCamps } from "./camps";
import { campCallList, logCampCall, rebookCampVisit } from "./call-list";
import { addCampCost, campReport } from "./report";
import {
  campStockInTransit, campStockOnHand, campStockReconciliation, dispenseCampMedicines, issueCampStock, receiveCampStock, returnCampStock,
  stockItemsAt,
} from "./stock";
import { renderCampCard } from "./card";
import { recordCampConsult } from "./consult";
import { CampError } from "./errors";
import { issueCampPass } from "./pass";
import { campRoster } from "./reads";
import { householdOf, registerAtCamp } from "./registration";
import { recordScreening } from "./screening";
import type { AppConfig } from "../../kernel/config";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";

/**
 * MEDICAL CAMPS #1156 — the camp's routes. Every route names its permission here AND the function
 * checks it again (`access.ts`), the pcpndt precedent: the decorator is the door, the function is the
 * lock, and a function called from a script or a test is still locked.
 */
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");
const num = (lo: number, hi: number) => z.number().min(lo).max(hi).nullish();

const campBody = z.object({
  title: z.string().min(1).max(160),
  campDate: isoDay,
  place: z.string().min(1).max(200),
  theme: z.enum(CAMP_THEMES),
  team: z.array(z.object({ userId: z.string().min(1).max(64), role: z.enum(CAMP_TEAM_ROLES) })).max(60).default([]),
  doctorIds: z.array(z.string().min(1).max(64)).max(20).default([]),
  passValidityDays: z.number().int().min(1).max(90).optional(),
  testDiscountPercent: z.number().int().min(0).max(100).optional(),
});
const registerBody = z.object({
  patientId: z.string().min(1).max(64).optional(),
  name: z.string().max(160).default(""),
  phone: z.string().min(10).max(20),
  ageYears: z.number().int().min(0).max(120),
  sex: z.enum(["male", "female", "other"]),
  village: z.string().max(160).optional(),
  consent: z.object({ whatsapp: z.boolean(), sms: z.boolean() }),
});
const screeningBody = z.object({
  bpSystolic: num(50, 300), bpDiastolic: num(20, 200), sugarMgdl: num(10, 900), hbGdl: num(2, 25), spo2: num(50, 100),
  heightCm: num(40, 250), weightKg: num(2, 300),
  visionLeft: z.string().max(12).nullish(), visionRight: z.string().max(12).nullish(),
});
const consultBody = z.object({
  doctorId: z.string().min(1).max(64),
  findings: z.string().max(2000).optional(),
  advice: z.string().max(2000).optional(),
  medicines: z.array(z.object({
    name: z.string().min(1).max(160), dose: z.string().max(60).default(""), frequency: z.string().max(60).default(""),
    days: z.number().int().min(1).max(90), qty: z.number().int().min(1).max(500),
  })).max(20).default([]),
});
const stockIssueBody = z.object({
  fromStoreId: z.string().min(1).max(64),
  lines: z.array(z.object({ itemId: z.string().min(1).max(64), qty: z.number().int().min(1).max(100_000) })).min(1).max(60),
});
const stockReceiveBody = z.object({ direction: z.enum(["in", "back"]) });
const stockReturnBody = z.object({ toStoreId: z.string().min(1).max(64) });
const dispenseBody = z.object({
  lines: z.array(z.object({ itemId: z.string().min(1).max(64), qty: z.number().int().min(1).max(500), batchId: z.string().min(1).max(64).optional() })).min(1).max(20),
});
const callBody = z.object({
  outcome: z.enum(CAMP_CALL_OUTCOMES), note: z.string().max(500).optional(), nextCallAt: z.string().datetime().optional(),
});
const rebookBody = z.object({ slotStart: z.string().datetime(), doctorId: z.string().min(1).max(64).optional() });
const costBody = z.object({ label: z.string().min(1).max(160), amountPaise: z.number().int().min(1).max(1_00_00_000_00) });
const passBody = z.object({
  doctorId: z.string().min(1).max(64).optional(),
  slotStart: z.string().datetime().optional(),
});

function parsed<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body);
  if (!r.success) throw new BadRequestException(r.error.issues);
  return r.data;
}

const STATUS: Record<string, number> = {
  user_actor_required: 403, forbidden: 403, unknown_camp: 404, unknown_registration: 404, unknown_patient: 404,
  doctor_not_at_camp: 409, no_doctor_for_pass: 409, no_camp_stock: 409, not_enough_camp_stock: 409, no_pass: 409,
};

function toHttp(e: unknown): never {
  if (e instanceof Error && e.name === "MaterialsError") {
    const code = (e as Error & { code?: string }).code ?? "materials";
    throw new HttpException({ statusCode: 409, message: e.message, code }, 409);
  }
  if (e instanceof CampError) {
    const status = STATUS[e.code] ?? 400;
    throw new HttpException({ statusCode: status, message: e.message, code: e.code, detail: e.detail }, status);
  }
  if (e instanceof OpdError) {
    const status = e.code === "slot_taken" ? 409 : e.code === "user_actor_required" || e.code === "registration_not_permitted" ? 403 : 400;
    throw new HttpException({ statusCode: status, message: e.message, code: e.code }, status);
  }
  throw e;
}

@Controller("camps")
export class CampsController {
  constructor(@Inject(DB) private readonly db: Db, @Inject(CONFIG) private readonly cfg: AppConfig) {}

  @Get()
  @RequirePermission("camps.read", "hospital")
  async list(@CurrentActor() actor: Actor): Promise<unknown> {
    try { return await listCamps(this.db, actor); } catch (e) { toHttp(e); }
  }

  @Post()
  @RequirePermission("camps.manage", "hospital")
  async create(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<unknown> {
    const input = parsed(campBody, body);
    try { return await createCamp(this.db, actor, input); } catch (e) { toHttp(e); }
  }

  /** The create form's pick lists: active OPD doctors and active staff. Names only. */
  @Get("options")
  @RequirePermission("camps.manage", "hospital")
  async options(): Promise<unknown> {
    const doctors = await this.db.select({ id: opdDoctors.id, displayName: opdDoctors.displayName, departmentId: opdDoctors.departmentId })
      .from(opdDoctors).where(eq(opdDoctors.active, true)).orderBy(asc(opdDoctors.displayName));
    const staff = await this.db.select({ id: users.id, fullName: users.fullName, username: users.username })
      .from(users).where(eq(users.active, true)).orderBy(asc(users.fullName)).limit(2000);
    return { doctors, staff, themes: CAMP_THEMES, roles: CAMP_TEAM_ROLES };
  }

  @Get("calls")
  @RequirePermission("camps.calls.work", "hospital")
  async calls(@CurrentActor() actor: Actor, @Query("campId") campId?: string): Promise<unknown> {
    try { return await campCallList(this.db, actor, campId === undefined || campId === "" ? {} : { campId }); } catch (e) { toHttp(e); }
  }

  @Get("household")
  @RequirePermission("camps.register", "hospital")
  async household(@CurrentActor() actor: Actor, @Query("phone") phone = ""): Promise<unknown> {
    try { return await householdOf(this.db, actor, phone); } catch (e) { toHttp(e); }
  }

  /** D8 — the front desk asks about a camp pass, by patient or by phone. */
  @Get("passes")
  @RequirePermission("opd.visits.open", "hospital")
  async passes(@CurrentActor() actor: Actor, @Query("patientId") patientId?: string, @Query("phone") phone?: string): Promise<unknown> {
    try {
      if (patientId !== undefined && patientId !== "") return [await visitPassStanding(this.db, patientId, new Date())];
      if (phone !== undefined && phone !== "") return await visitPassesByPhone(this.db, actor, phone, new Date());
      throw new BadRequestException("patientId or phone");
    } catch (e) { toHttp(e); }
  }

  @Get("doctors/:doctorId/slots")
  @RequirePermission("camps.pass.issue", "hospital")
  async slots(@Param("doctorId") doctorId: string, @Query("date") date = ""): Promise<unknown> {
    const day = parsed(isoDay, date);
    try { return await availableSlots(this.db, doctorId, day); } catch (e) { toHttp(e); }
  }

  @Get(":campId")
  @RequirePermission("camps.read", "hospital")
  async get(@CurrentActor() actor: Actor, @Param("campId") campId: string): Promise<unknown> {
    try { return await getCamp(this.db, actor, campId); } catch (e) { toHttp(e); }
  }

  @Get(":campId/roster")
  @RequirePermission("camps.read", "hospital")
  async roster(@CurrentActor() actor: Actor, @Param("campId") campId: string): Promise<unknown> {
    try { return await campRoster(this.db, actor, campId); } catch (e) { toHttp(e); }
  }

  @Post(":campId/registrations")
  @RequirePermission("camps.register", "hospital")
  async register(@CurrentActor() actor: Actor, @Param("campId") campId: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(registerBody, body);
    try {
      return await registerAtCamp(this.db, actor, {
        campId, name: input.name, phone: input.phone, ageYears: input.ageYears, sex: input.sex, consent: input.consent,
        ...(input.patientId === undefined ? {} : { patientId: input.patientId }),
        ...(input.village === undefined ? {} : { village: input.village }),
      });
    } catch (e) { toHttp(e); }
  }

  @Put("registrations/:registrationId/screening")
  @RequirePermission("camps.register", "hospital")
  async screening(@CurrentActor() actor: Actor, @Param("registrationId") registrationId: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(screeningBody, body);
    try { return await recordScreening(this.db, actor, registrationId, input); } catch (e) { toHttp(e); }
  }

  @Put("registrations/:registrationId/consult")
  @RequirePermission("camps.consult", "hospital")
  async consult(@CurrentActor() actor: Actor, @Param("registrationId") registrationId: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(consultBody, body);
    try {
      return await recordCampConsult(this.db, actor, registrationId, {
        doctorId: input.doctorId, medicines: input.medicines,
        ...(input.findings === undefined ? {} : { findings: input.findings }),
        ...(input.advice === undefined ? {} : { advice: input.advice }),
      });
    } catch (e) { toHttp(e); }
  }

  @Post("registrations/:registrationId/pass")
  @RequirePermission("camps.pass.issue", "hospital")
  async pass(@CurrentActor() actor: Actor, @Param("registrationId") registrationId: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(passBody, body);
    try {
      return await issueCampPass(this.db, actor, registrationId, {
        ...(input.doctorId === undefined ? {} : { doctorId: input.doctorId }),
        ...(input.slotStart === undefined ? {} : { slotStart: new Date(input.slotStart) }),
      });
    } catch (e) { toHttp(e); }
  }

  /** The card as `{ title, page, html }`: the browser opens the html and prints it on the paper chosen. */
  @Get("registrations/:registrationId/card")
  @RequirePermission("camps.read", "hospital")
  async card(@CurrentActor() actor: Actor, @Param("registrationId") registrationId: string, @Query("paper") paper = "thermal"): Promise<unknown> {
    if (paper !== "thermal" && paper !== "a4") throw new BadRequestException("paper is thermal or a4");
    try { return await renderCampCard(this.db, this.cfg, actor, registrationId, paper); } catch (e) { toHttp(e); }
  }

  // ── PART 2 (#1156): stock (D5), the call log and rebook (D9), the report and costs (D10) ──

  /** The stock tab: what went out, what came back, what is still in transit, and the pharmacy stores to pick. */
  @Get(":campId/stock")
  @RequirePermission("camps.read", "hospital")
  async stock(@CurrentActor() actor: Actor, @Param("campId") campId: string): Promise<unknown> {
    try {
      const stores = (await listStores(this.db)).filter((st) => (st.attributes as { domain?: string } | null)?.domain !== "camp")
        .map((st) => ({ id: st.id, code: st.code, name: st.name }));
      return {
        reconciliation: await campStockReconciliation(this.db, actor, campId),
        inTransit: await campStockInTransit(this.db, campId),
        onHand: await campStockOnHand(this.db, campId),
        stores,
      };
    } catch (e) { toHttp(e); }
  }

  @Get(":campId/stock/items")
  @RequirePermission("camps.dispense", "hospital")
  async stockItems(@CurrentActor() actor: Actor, @Query("storeId") storeId = "", @Query("q") q = ""): Promise<unknown> {
    try { return await stockItemsAt(this.db, actor, storeId, q); } catch (e) { toHttp(e); }
  }

  @Post(":campId/stock/issue")
  @RequirePermission("camps.dispense", "hospital")
  async stockIssue(@CurrentActor() actor: Actor, @Param("campId") campId: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(stockIssueBody, body);
    try { return await issueCampStock(this.db, actor, campId, input); } catch (e) { toHttp(e); }
  }

  @Post(":campId/stock/receive")
  @RequirePermission("camps.dispense", "hospital")
  async stockReceive(@CurrentActor() actor: Actor, @Param("campId") campId: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(stockReceiveBody, body);
    try { return await receiveCampStock(this.db, actor, campId, input); } catch (e) { toHttp(e); }
  }

  @Post(":campId/stock/return")
  @RequirePermission("camps.dispense", "hospital")
  async stockReturn(@CurrentActor() actor: Actor, @Param("campId") campId: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(stockReturnBody, body);
    try { return await returnCampStock(this.db, actor, campId, input); } catch (e) { toHttp(e); }
  }

  @Post("registrations/:registrationId/dispense")
  @RequirePermission("camps.dispense", "hospital")
  async dispense(@CurrentActor() actor: Actor, @Param("registrationId") registrationId: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(dispenseBody, body);
    try {
      return await dispenseCampMedicines(this.db, actor, registrationId, {
        lines: input.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, ...(l.batchId === undefined ? {} : { batchId: l.batchId }) })),
      });
    } catch (e) { toHttp(e); }
  }

  @Post("registrations/:registrationId/calls")
  @RequirePermission("camps.calls.work", "hospital")
  async call(@CurrentActor() actor: Actor, @Param("registrationId") registrationId: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(callBody, body);
    try {
      return await logCampCall(this.db, actor, registrationId, {
        outcome: input.outcome,
        ...(input.note === undefined ? {} : { note: input.note }),
        ...(input.nextCallAt === undefined ? {} : { nextCallAt: new Date(input.nextCallAt) }),
      });
    } catch (e) { toHttp(e); }
  }

  @Post("registrations/:registrationId/rebook")
  @RequirePermission("camps.calls.work", "hospital")
  async rebook(@CurrentActor() actor: Actor, @Param("registrationId") registrationId: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(rebookBody, body);
    try {
      return await rebookCampVisit(this.db, actor, registrationId, {
        slotStart: new Date(input.slotStart), ...(input.doctorId === undefined ? {} : { doctorId: input.doctorId }),
      });
    } catch (e) { toHttp(e); }
  }

  @Get(":campId/report")
  @RequirePermission("camps.read", "hospital")
  async report(@CurrentActor() actor: Actor, @Param("campId") campId: string): Promise<unknown> {
    try { return await campReport(this.db, actor, campId); } catch (e) { toHttp(e); }
  }

  @Post(":campId/costs")
  @RequirePermission("camps.manage", "hospital")
  async cost(@CurrentActor() actor: Actor, @Param("campId") campId: string, @Body() body: unknown): Promise<unknown> {
    const input = parsed(costBody, body);
    try { return await addCampCost(this.db, actor, campId, input); } catch (e) { toHttp(e); }
  }
}
