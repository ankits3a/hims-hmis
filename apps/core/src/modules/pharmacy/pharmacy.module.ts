import { Module } from "@nestjs/common";
import { registerDocumentRenderer } from "../../kernel/printing/render";
import { registerShelfLookup } from "../formulary";
import { shelfMarks } from "./doctor-stock";
import { PharmacyAdrController } from "./pharmacy-adr.controller";
import { PharmacyBillsController } from "./pharmacy-bills.controller";
import { PharmacyIncidentsController } from "./pharmacy-incidents.controller";
import { PharmacyColdChainController } from "./pharmacy-cold-chain.controller";
import { PharmacyTraysController } from "./pharmacy-trays.controller";
import { PharmacyLabelsController } from "./pharmacy-labels.controller";
import { renderLabelJob } from "./labels";
import { PharmacyControlledController } from "./pharmacy-controlled.controller";
import { PharmacyCounterController } from "./pharmacy-counter.controller";
import { PharmacyCycleCountController } from "./pharmacy-cycle-count.controller";
import { PharmacyDoctorController } from "./pharmacy-doctor.controller";
import { PharmacyItemsController } from "./pharmacy-items.controller";
import { PharmacyMessagesController } from "./pharmacy-messages.controller";
import { PharmacyOfficeController } from "./pharmacy-office.controller";
import { PharmacyOpeningStockController } from "./pharmacy-opening-stock.controller";
import { PharmacyPharmacistsController } from "./pharmacy-pharmacists.controller";
import { PharmacyReportsController } from "./pharmacy-reports.controller";
import { PharmacyTallyController } from "./pharmacy-tally.controller";
import { PharmacyMetricsController } from "./pharmacy-metrics.controller";
import { PharmacyDisplayController } from "./pharmacy-display.controller";
import { PharmacyDowntimeController, PharmacyRetailController } from "./pharmacy-retail.controller";
import { PharmacyUpiController } from "./pharmacy-upi.controller";
import { renderPharmacyPaper } from "./print";
import { registerUpiDrawerGuard } from "./upi-qr";
import type { OnModuleInit } from "@nestjs/common";

/**
 * PHARMACY P1 — the desk's bill and labels are drawn by THIS module and printed by the kernel's
 * relay. Exported so a suite can register them without booting Nest (`registerOpdEncounterResolver`'s
 * reasoning); `onModuleInit` is the production path. Returns the unregister.
 */
/**
 * #1142 — the OPD shelf in the doctor's medicine search: the formulary's prescribing search asks this module for
 * each row's mark (`doctor-stock.ts` `shelfMarks`). Exported so a suite can register it without booting Nest;
 * `onModuleInit` is the production path. Returns the unregister.
 */
export function registerPrescribingShelf(): () => void {
  return registerShelfLookup((db, medicineIds) => shelfMarks(db, medicineIds));
}

export function registerPharmacyPrinting(): () => void {
  const off = [
    registerDocumentRenderer("pharmacy_bill", (db, params, now, requester) => renderPharmacyPaper(db, "pharmacy_bill", params, now, requester)),
    registerDocumentRenderer("pharmacy_labels", (db, params, now, requester) => renderPharmacyPaper(db, "pharmacy_labels", params, now, requester)),
    // GAP A6 — the rack and strip stickers.
    registerDocumentRenderer("pharmacy_rack_label", (db, params) => renderLabelJob(db, "pharmacy_rack_label", params)),
    registerDocumentRenderer("pharmacy_strip_label", (db, params) => renderLabelJob(db, "pharmacy_strip_label", params)),
  ];
  return () => { for (const f of off) f(); };
}

/**
 * PLAN 16c — the module. T1 shipped it inert; T2 mounted the sale-items controller, T3 the
 * counter's (the `LabModule` precedent). P2 mounted the register of pharmacists; P19 the walk-in
 * retail counter; P20 the paper-dispense entry; Consult v2 the doctor's read of the shelf; parity
 * P1 the desk's paper; P6 (patient messages) the desk's consent chip and the office's Messages side; stage D1 the ADR register; stage D2 the medication incident log; stage D3 the fridge log; stage D4 the emergency trays; gap A6 the rack and strip labels; spec #1070 the bill correction.
 */
@Module({ controllers: [PharmacyItemsController, PharmacyCounterController, PharmacyPharmacistsController, PharmacyRetailController, PharmacyDowntimeController, PharmacyDoctorController, PharmacyOfficeController, PharmacyReportsController, PharmacyTallyController, PharmacyControlledController, PharmacyMessagesController, PharmacyOpeningStockController, PharmacyAdrController, PharmacyIncidentsController, PharmacyColdChainController, PharmacyTraysController, PharmacyLabelsController, PharmacyMetricsController, PharmacyCycleCountController, PharmacyBillsController, PharmacyUpiController, PharmacyDisplayController] })
export class PharmacyModule implements OnModuleInit {
  onModuleInit(): void {
    registerPharmacyPrinting();
    registerPrescribingShelf();
    // Spec #1073 D7 — a drawer does not close while a UPI QR its cashier showed is still waiting.
    registerUpiDrawerGuard();
  }
}
