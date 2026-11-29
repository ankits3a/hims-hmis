import { and, eq, inArray } from "drizzle-orm";
import { withTx } from "../../kernel/db/client";
import { labOrderables } from "../../kernel/db/schema";
import { OrderError } from "../../kernel/orders/errors";
import { BillingError } from "../billing";
import { LabError, placeLabOrder } from "../lab";
import { placeImagingOrder, RadiologyError } from "../radiology";
import { routeTests } from "./route";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";
import type { OrderKindDecl } from "../../kernel/orders/kinds";
import type { OrderItemLaterality } from "../../kernel/db/schema/orders";
import type { DeskOrderResult } from "../lab";
import type { PlaceImagingOrderResult } from "../radiology";
import type { RoutedTests } from "./route";

/**
 * ═══ THE ORDERING SEAM (owner 2026-10-10, decision 0067) ═══
 *
 * *"Build the functionality so that when the screens are built then it will be easy to get started."*
 * One call takes an episode number, the tests and the ordering doctor, and sends each test to the
 * department that does it: lab tests become one lab order (placed and billed in one atom, the desk's
 * own `placeLabOrder`), imaging studies one imaging order, outside tests come back to be printed.
 *
 * Any episode series the kernel can resolve works — `V` (OPD) and `D` (day-care) today; an IPD or
 * Emergency module registers its letter with `registerEncounterResolver` and calls this, and nothing
 * here changes. Who may order is the kernel's rule (`placeOrder`): a doctor holds `orders.place` and
 * each department's place permission; the free-test automatic order is a `system` actor naming its
 * protocol.
 *
 * Each department is its OWN transaction and its own answer. A refused lab order (a consent test, an
 * unacknowledged duplicate) does not take the X-ray down with it: the refusal comes back under
 * `skipped` with the department's own words, for the screen to show and the desk to finish.
 */
export type OrderTestsInput = {
  patientId: string;
  /** The episode NUMBER (`V…`, `D…`, and later the IPD / Emergency series). */
  encounterNo: string;
  /** The IST calendar day of the episode, resolved by the caller. */
  serviceDate: string;
  orderingClinicianId: string;
  serviceIds: readonly string[];
  /** Why — required by imaging (`requiresIndication`); also kept on the lab order's events. */
  indication: string;
  priority?: "routine" | "urgent" | "stat";
  /** A `system` actor's rule. Required for a system actor, ignored for a person. */
  protocolRef?: string;
  /** Limit the departments ordered (the free-test order orders only what is free). Default: both. */
  departments?: { lab: boolean; imaging: boolean };
  /**
   * #1080 — the side of each sided study, by service id (`{ [serviceId]: "left" }`). Imaging refuses a
   * side-applicable study without one; the refusal comes back under `skipped` like any other.
   */
  laterality?: Readonly<Record<string, OrderItemLaterality>>;
  /**
   * ER lane 3 (#810) — the lab duplicates the caller has shown and accepted (`duplicateOfItemId`s, the lab desk's own
   * acknowledgement). The emergency department passes them: a repeated STAT test is a warning there, never a block.
   */
  acknowledgedDuplicates?: readonly string[];
};

export type SkippedDepartment = { department: "lab" | "imaging"; serviceIds: string[]; code: string; message: string };

export type OrderTestsResult = {
  routed: RoutedTests;
  lab: DeskOrderResult | null;
  imaging: PlaceImagingOrderResult | null;
  skipped: SkippedDepartment[];
};

/** A department's refusal that the desk can finish by hand. Anything else (a bug, the database) is thrown. */
function refusal(e: unknown): { code: string; message: string } | null {
  // #785 review: billing's running-bill refusals (`running_bill_unavailable`, `ipd_running_bill`) are a department's too.
  if (e instanceof LabError || e instanceof RadiologyError || e instanceof OrderError || e instanceof BillingError) {
    return { code: (e as { code: string }).code, message: e.message };
  }
  return null;
}

/**
 * E4.2 (#734) — what an IPD caller needs so a retry never orders twice: `tx` runs the LAB order inside the caller's
 * transaction (a savepoint: a lab refusal rolls back only the lab's writes), so the caller's own row and the order commit
 * together; `imagingKey` is handed to radiology's own idempotency (`placeImagingOrder`), so a retried imaging order
 * replays the first one. Both optional: every existing caller is unchanged.
 *
 * #785 — with `tx`, the IMAGING order runs in the caller's transaction too (radiology's own `withTx` becomes a savepoint):
 * an inpatient's scan posts a line to the running bill under the admission's lock, which the caller already holds — a
 * second connection would wait on that lock for ever. A radiology refusal still rolls back only its savepoint.
 */
export type OrderTestsOpts = { tx?: Tx; imagingKey?: string };

export async function orderTests(
  db: Db,
  actor: Actor,
  decls: readonly OrderKindDecl[],
  input: OrderTestsInput,
  now: Date = new Date(),
  opts: OrderTestsOpts = {},
): Promise<OrderTestsResult> {
  const routed = await routeTests(db, input.serviceIds);
  const want = input.departments ?? { lab: true, imaging: true };
  const result: OrderTestsResult = { routed, lab: null, imaging: null, skipped: [] };
  const protocol = actor.type === "system" ? { protocolRef: input.protocolRef } : {};

  /**
   * A test that needs the patient's written consent (HIV and the like) is never ordered by the system:
   * consent is taken by a person at the desk. It comes back under `skipped`, and the rest still go.
   */
  let labIds = routed.lab;
  if (actor.type === "system" && labIds.length > 0) {
    const consent = new Set((await db.select({ id: labOrderables.serviceId }).from(labOrderables)
      .where(and(inArray(labOrderables.serviceId, labIds), eq(labOrderables.consentRequired, true)))).map((r) => r.id));
    if (consent.size > 0) {
      result.skipped.push({
        department: "lab", serviceIds: [...consent], code: "consent_required",
        message: "needs the patient's written consent — the lab desk orders it after taking consent",
      });
      labIds = labIds.filter((id) => !consent.has(id));
    }
  }

  if (want.lab && labIds.length > 0) {
    try {
      const inTx = (tx: Tx) => placeLabOrder(tx, actor, decls, {
        patientId: input.patientId, encounterNo: input.encounterNo, serviceDate: input.serviceDate,
        orderingClinicianId: input.orderingClinicianId, priority: input.priority,
        items: labIds.map((serviceId) => ({ serviceId })),
        /**
         * The bill waits for the money while the REPORT is held — the lab's own rule for an order the
         * counter did not take payment for (`holdUntilPaid`, DD23's interlock). A free test bills ₹0.
         */
        holdUntilPaid: { reason: "ordered by the doctor; paid at the lab counter" },
        ...(input.acknowledgedDuplicates === undefined ? {} : { acknowledgedDuplicates: input.acknowledgedDuplicates }),
        ...protocol,
      }, now);
      result.lab = opts.tx === undefined
        ? await withTx(db, inTx)
        : await (opts.tx as unknown as { transaction: <T>(f: (sp: Tx) => Promise<T>) => Promise<T> }).transaction(inTx);
    } catch (e) {
      const r = refusal(e);
      if (r === null) throw e;
      result.skipped.push({ department: "lab", serviceIds: labIds, ...r });
    }
  }

  if (want.imaging && routed.imaging.length > 0) {
    try {
      result.imaging = await placeImagingOrder(opts.tx === undefined ? db : (opts.tx as unknown as Db), actor, decls, {
        patientId: input.patientId, encounterNo: input.encounterNo, serviceDate: input.serviceDate,
        orderingClinicianId: input.orderingClinicianId, priority: input.priority, indication: input.indication,
        items: routed.imaging.map((serviceId) => ({ serviceId, laterality: input.laterality?.[serviceId] ?? null })),
        ...protocol,
      }, opts.imagingKey, now);
    } catch (e) {
      const r = refusal(e);
      if (r === null) throw e;
      result.skipped.push({ department: "imaging", serviceIds: routed.imaging, ...r });
    }
  }
  return result;
}
