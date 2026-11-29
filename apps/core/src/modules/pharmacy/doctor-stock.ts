import { equivalentMedicines } from "../formulary";
import type { ShelfMark } from "../formulary";
import { availableQtyByItem, findStoreByCode, stockLevelsAt } from "../materials";
import { OPD_PHARMACY_STORE_CODE, REFUSED_FLAGS } from "./config";
import { shelfByMedicine } from "./shelf";
import type { Db } from "../../kernel/db/client";
import type { ShelfEntry } from "./shelf";

/**
 * ═══ CONSULT V2 — WHAT THE PHARMACY CAN HAND OVER, SHOWN TO THE DOCTOR WHILE THEY PRESCRIBE ═══
 *
 * Owner, 2026-09-23: every medicine on the doctor's screen shows how many the pharmacy has; at zero the
 * screen offers an alternative, and the doctor may ignore it. This states, it changes nothing: no
 * reservation, no substitution, no gate on the prescription.
 *
 * "How many" is SELLABLE stock (D13): `availableQtyByItem`, the predicate the FEFO pick obeys — expired,
 * recalled, reserved and frozen quantities excluded — at the OPD pharmacy store. Never the raw on-hand.
 *
 * UNKNOWN IS NOT ZERO. When there is no OPD pharmacy store, or no medicine is on sale at all (a hospital
 * whose pharmacy is not open), every answer is `null` and the screen shows no tag. Telling a doctor
 * "0 in stock" about a pharmacy that does not exist would push them to switch a correct prescription.
 *
 * A medicine the shelf does not carry IS a real zero: this pharmacy cannot hand it over. Its
 * alternatives are what `alternativesFor` would offer at the counter — the same composition among what
 * the shelf carries, minus what this counter may not dispense — kept to those with stock, most first.
 */
export type DoctorStockAlternative = { medicineId: string; brandName: string; strengthLabel: string | null; available: number; unit: string };
export type DoctorStock = { medicineId: string; available: number | null; unit: string | null; alternatives: DoctorStockAlternative[] };

const MAX_ALTERNATIVES = 3;

/**
 * The OPD pharmacy's store and what it has on sale, or null when the pharmacy is not open (no store, nothing on
 * sale). ONE rule for every doctor-facing read of the shelf: the line's count here and the search's marks
 * (`shelfMarks`, #1142) say "unknown" on exactly the same days.
 */
async function openShelf(db: Db): Promise<{ storeId: string; shelf: Map<string, ShelfEntry> } | null> {
  const store = await findStoreByCode(db, OPD_PHARMACY_STORE_CODE);
  if (store === undefined) return null;
  const shelf = await shelfByMedicine(db);
  if (shelf.size === 0) return null;
  return { storeId: store.id, shelf };
}

export async function stockForDoctor(db: Db, medicineIds: readonly string[], now: Date = new Date()): Promise<DoctorStock[]> {
  const ids = [...new Set(medicineIds)].filter((id) => id !== "");
  if (ids.length === 0) return [];
  const unknown = (): DoctorStock[] => ids.map((medicineId) => ({ medicineId, available: null, unit: null, alternatives: [] }));

  const open = await openShelf(db);
  if (open === null) return unknown();
  const { storeId, shelf } = open;

  const onShelf = ids.map((id) => shelf.get(id)).filter((e): e is NonNullable<typeof e> => e !== undefined);
  const available = await availableQtyByItem(db, storeId, onShelf.map((e) => e.item.id), now);

  const out: DoctorStock[] = [];
  for (const medicineId of ids) {
    const entry = shelf.get(medicineId);
    // #1069 — stock of a new item waiting for approval cannot leave the counter yet: the doctor sees none of it.
    const qty = entry === undefined || entry.item.approvalState === "pending" ? 0 : (available.get(entry.item.id) ?? 0);
    const row: DoctorStock = { medicineId, available: qty, unit: entry?.item.baseUom ?? null, alternatives: [] };
    if (qty === 0) {
      const candidates = (await equivalentMedicines(db, medicineId, { among: [...shelf.keys()] }))
        .filter((m) => m.scheduleFlag === null || !(REFUSED_FLAGS as readonly string[]).includes(m.scheduleFlag));
      const entries = candidates.map((m) => ({ m, e: shelf.get(m.id)! })).filter((x) => x.e.item.approvalState !== "pending");
      const qtys = await availableQtyByItem(db, storeId, entries.map((x) => x.e.item.id), now);
      row.alternatives = entries
        .map(({ m, e }) => ({ medicineId: m.id, brandName: m.brandName, strengthLabel: m.strengthLabel, available: qtys.get(e.item.id) ?? 0, unit: e.item.baseUom }))
        .filter((a) => a.available > 0)
        .sort((a, b) => b.available - a.available)
        .slice(0, MAX_ALTERNATIVES);
      if (row.unit === null) row.unit = row.alternatives[0]?.unit ?? null; // not carried here: the unit its alternatives count in
    }
    out.push(row);
  }
  return out;
}

/**
 * ═══ #1142 — THE SHELF'S WORD FOR EACH MEDICINE, FOR THE DOCTOR'S SEARCH LIST ═══
 *
 * A mark for every medicine the OPD shelf carries, and for every id asked about: `in_stock`, `low` (above zero
 * and at or below the reorder level set for the OPD store; an item with no level is never low), `out` (carried,
 * nothing sellable) or `not_stocked`. "Sellable" is `availableQtyByItem` at the OPD store — the count the line's
 * tag shows (`stockForDoctor`), read for the same item of each medicine (`shelfByMedicine`). Null when the
 * pharmacy is not open, and then the search answers as it did before. The list shows the word only: no count,
 * no price (the doctor never sees payment).
 *
 * Registered into the formulary's prescribing search by `registerPrescribingShelf` (`pharmacy.module.ts`).
 */
export async function shelfMarks(db: Db, medicineIds: readonly string[], now: Date = new Date()): Promise<Map<string, ShelfMark> | null> {
  const open = await openShelf(db);
  if (open === null) return null;
  const { storeId, shelf } = open;
  const entries = [...shelf.values()];
  const itemIds = entries.map((e) => e.item.id);
  const [available, levels] = await Promise.all([availableQtyByItem(db, storeId, itemIds, now), stockLevelsAt(db, storeId, itemIds)]);

  const out = new Map<string, ShelfMark>();
  for (const e of entries) {
    const qty = available.get(e.item.id) ?? 0;
    const reorder = levels.get(e.item.id)?.reorderBase;
    out.set(e.medicineId, qty === 0 ? "out" : reorder !== undefined && qty <= reorder ? "low" : "in_stock");
  }
  for (const id of medicineIds) if (!out.has(id)) out.set(id, "not_stocked");
  return out;
}
