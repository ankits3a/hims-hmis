import { Body, Controller, Get, Headers, Inject, Param, Post } from "@nestjs/common";
import { z } from "zod";
import { DB, DOCUMENT_STORE } from "../../kernel/tokens";
import { CurrentActor, RequirePermission } from "../../kernel/auth/decorators";
import { withIdempotency } from "../billing";
import { PharmacyError } from "./errors";
import { PHARMACY_IDEMPOTENT_ROUTES, discountOnBillSchema, idSchema, parsed, toHttp } from "./pharmacy-http";
import { confirmDispenseUpi, confirmRetailUpi, getUpiQr, showDispenseUpiQr, showRetailUpiQr, voidUpiQr } from "./upi-qr";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";
import type { DocumentStore } from "../../kernel/documents/store";
import type { DispenseView } from "./queue";
import type { RetailSaleView } from "./retail";
import type { UpiQrAnswer, UpiQrView } from "./upi-qr";

const paise = z.number().int().nonnegative().max(1_000_000_000);
/** The bill a QR is drawn for, as the desk holds it: a split's cash part, pharmacy credit spent first, the discount. */
const billBody = z.object({ cashPaise: paise.optional(), useCreditPaise: z.number().int().positive().optional(), discount: discountOnBillSchema.optional() });
const receivedBody = billBody.extend({ refText: z.string().max(120) });
const retailLine = z.object({
  medicineId: idSchema, itemId: idSchema.optional(), qtyBase: z.number().int().positive().max(100_000), batchId: idSchema.optional(), scan: z.string().min(1).max(200).optional(),
});
const retailBody = z.object({
  draftId: idSchema, patientId: idSchema.optional(), lines: z.array(retailLine).min(1).max(50), cashPaise: paise.optional(), discount: discountOnBillSchema.optional(),
});
const retailReceivedBody = z.object({
  customer: z.union([
    z.object({ existingId: idSchema }),
    z.object({
      register: z.object({
        name: z.string().trim().min(1).max(120),
        sex: z.enum(["male", "female", "other", "unknown"]),
        ageYears: z.number().int().min(0).max(130).optional(),
        phone: z.string().regex(/^[6-9]\d{9}$/, "10-digit Indian mobile").optional(),
        addressLine: z.string().max(300).optional(),
      }),
      acknowledgedDuplicates: z.boolean().optional(),
    }),
  ]),
  lines: z.array(retailLine).min(1).max(50),
  prescription: z.object({
    prescriberName: z.string().max(120), prescriberRegNo: z.string().max(60), prescriberAddress: z.string().max(300), rxDate: z.string().max(10),
    photo: z.object({ mimeType: z.enum(["image/jpeg", "image/png", "application/pdf"]), imageBase64: z.string().min(1) }),
  }).optional(),
  panNumber: z.string().max(10).optional(),
  form60: z.boolean().optional(),
  discount: discountOnBillSchema.optional(),
  draftId: idSchema.optional(),
  cashPaise: paise.optional(),
  refText: z.string().max(120),
});
const voidBody = z.object({ reason: z.enum(["mode_changed", "bill_changed"]) });

/**
 * SPEC #1073 — the UPI QR for the exact bill, at the desk's bill column and at the walk-in counter (`upi-qr.ts`).
 * Showing and confirming take the money keys' own permission (`billing.invoice.issue` at the desk,
 * `pharmacy.retail.sell` at the walk-in counter); reading and voiding a QR admit either.
 */
@Controller("pharmacy")
export class PharmacyUpiController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(DOCUMENT_STORE) private readonly documents: DocumentStore,
  ) {}

  @RequirePermission("billing.invoice.issue", "hospital")
  @Post("dispenses/:id/upi-qr")
  async showForDispense(@CurrentActor() actor: Actor, @Param("id") id: string, @Body() body: unknown): Promise<UpiQrAnswer> {
    const input = parsed(billBody, body);
    try {
      return await showDispenseUpiQr(this.db, actor, id, input, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("billing.invoice.issue", "hospital")
  @Post("dispenses/:id/upi-qr/:qrId/received")
  async receivedForDispense(
    @CurrentActor() actor: Actor, @Param("id") id: string, @Param("qrId") qrId: string, @Body() body: unknown, @Headers("idempotency-key") key?: string,
  ): Promise<DispenseView> {
    const input = parsed(receivedBody, body);
    try {
      const qr = await getUpiQr(this.db, actor, qrId, new Date());
      if (qr.dispenseId !== id) throw new PharmacyError("unknown_upi_qr", `UPI QR ${qrId} is not this ticket's`);
      return await withIdempotency(this.db, { actorId: actor.id, route: PHARMACY_IDEMPOTENT_ROUTES.dispenseUpiReceived, key }, { id, qrId, ...input },
        () => confirmDispenseUpi(this.db, actor, qrId, input, new Date()));
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.retail.sell", "hospital")
  @Post("retail/upi-qr")
  async showForCart(@CurrentActor() actor: Actor, @Body() body: unknown): Promise<UpiQrAnswer> {
    const input = parsed(retailBody, body);
    try {
      return await showRetailUpiQr(this.db, actor, input, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("pharmacy.retail.sell", "hospital")
  @Post("retail/upi-qr/:qrId/received")
  async receivedForCart(@CurrentActor() actor: Actor, @Param("qrId") qrId: string, @Body() body: unknown, @Headers("idempotency-key") key?: string): Promise<RetailSaleView> {
    const input = parsed(retailReceivedBody, body);
    const { prescription, ...rest } = input;
    try {
      return await confirmRetailUpi(this.db, this.documents, actor, qrId, {
        ...rest,
        ...(prescription === undefined ? {} : {
          prescription: {
            prescriberName: prescription.prescriberName, prescriberRegNo: prescription.prescriberRegNo,
            prescriberAddress: prescription.prescriberAddress, rxDate: prescription.rxDate,
            photo: { mimeType: prescription.photo.mimeType, bytes: Buffer.from(prescription.photo.imageBase64, "base64") },
          },
        }),
      }, key, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  @RequirePermission("billing.invoice.issue", "hospital", { alsoAdmits: ["pharmacy.retail.sell"] })
  @Get("upi-qrs/:qrId")
  async read(@CurrentActor() actor: Actor, @Param("qrId") qrId: string): Promise<UpiQrView> {
    try {
      return await getUpiQr(this.db, actor, qrId, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }

  /** "Change mode", or the bill changed on the screen: the QR stops waiting (a walk-in hold goes back on the shelf). */
  @RequirePermission("billing.invoice.issue", "hospital", { alsoAdmits: ["pharmacy.retail.sell"] })
  @Post("upi-qrs/:qrId/void")
  async void(@CurrentActor() actor: Actor, @Param("qrId") qrId: string, @Body() body: unknown): Promise<UpiQrView> {
    const input = parsed(voidBody, body);
    try {
      return await voidUpiQr(this.db, actor, qrId, input.reason, new Date());
    } catch (e) {
      return toHttp(e);
    }
  }
}
