import { and, eq, gt, sql } from "drizzle-orm";
import { counterPackOf } from "@hmis/contracts";
import { hasPermission } from "../../kernel/auth/permissions";
import { anyOfText } from "../../kernel/db/any-of";
import { items, pharmacySaleItems, stockBalances } from "../../kernel/db/schema";
import { MAX_IDS, medicinesByIds, ndpsClassByMedicine } from "../formulary";
import { findDuplicateItems, findStoreByCode, listStores, regulationsInForce, stockLevelsAt, uomsByItems } from "../materials";
import { OPD_PHARMACY_STORE_CODE, RETAIL_PHARMACY_STORE_CODE } from "./config";
import { PharmacyError } from "./errors";
import { ITEMS_APPROVE_PERMISSION, LOOSE_BASE_UNITS } from "./item-approval";
import { shelfLocationsFor } from "./shelf-locations";
import type { Actor } from "@hmis/contracts";
import type { Db } from "../../kernel/db/client";
import type { DuplicateSuggestion, ItemRow, StockLevel } from "../materials";
import type { MedicineWithSalts, NdpsClass } from "../formulary";

/**
 * ═══ CATALOGUE HYGIENE (#1069) — WHAT THE ITEM MASTER IS MISSING, COUNTED, PER STORE ═══
 *
 * Missing data used to show only in the stand-up check (`scripts/standup-check.ts` `pharmacy_gst_slab_set`) or by its
 * effect: a drug with no slab sells as exempt (`price.ts` `gstCategoryFor(null)`), an unclassified narcotic slips into
 * PHARM-OPD (`materials/controlled.ts` `planCustody` keys on the storage class). The items view now counts it.
 *
 * THE ITEMS COUNTED at a store: live drug items (active, not merged) with stock on hand there, and — at a counter
 * (`PHARM-OPD`, `PHARM-RETAIL`) — every item on sale, since a counter sells what is on sale whether or not its shelf
 * holds it today. Nine checks, each a chip with its count and the list behind it:
 *
 *   no_gst_slab · no_hsn · no_counter_pack (a loose-dose drug — tablet, capsule — with no strip) · no_schedule (on the
 *   formulary medicine) · ndps_storage_mismatch (an NDPS class on the medicine but not the cabinet's storage class, or
 *   the cabinet's storage class on a drug that is neither NDPS nor Schedule X) · no_mrp (no price regulation in force) ·
 *   no_shelf_location (at this store) · no_min_max (at this store) · near_duplicates (materials' merge finder; read only
 *   by a holder of `materials.items.merge`, whose list it is — absent, `null`, for anybody else).
 *
 * Read-only. The fixes are the existing acts, each under its own grant; the screen puts each in the row.
 */
export const QUALITY_CHECKS = [
  "no_gst_slab", "no_hsn", "no_counter_pack", "no_schedule", "ndps_storage_mismatch", "no_mrp", "no_shelf_location", "no_min_max", "near_duplicates",
] as const;
export type QualityCheckKey = (typeof QUALITY_CHECKS)[number];

const COUNTER_STORES: readonly string[] = [OPD_PHARMACY_STORE_CODE, RETAIL_PHARMACY_STORE_CODE];
const MERGE_PERMISSION = "materials.items.merge";

export type QualityItem = {
  itemId: string; code: string; name: string; baseUom: string;
  medicineId: string | null; medicineName: string | null;
  gstRateBps: number | null; hsnCode: string | null; schedule: string | null;
  storageClass: string; ndpsClass: NdpsClass | null;
  packs: { uom: string; multiplier: number }[];
  counterPack: { uom: string; multiplier: number } | null;
  mrpPaise: number | null; mrpUom: string | null;
  /** At the store asked about. */
  shelf: string | null; levels: StockLevel | null; onHandBase: number;
  onSale: boolean;
  /** A new item still waiting for approval (#1069). */
  pending: boolean;
};

export type QualityCheck = { key: QualityCheckKey; count: number; itemIds: string[] };

export type CatalogueQuality = {
  store: { id: string; code: string; name: string };
  /** The pharmacy's stores the screen may switch to. */
  stores: { id: string; code: string; name: string }[];
  checks: QualityCheck[];
  items: QualityItem[];
  /** The near-duplicate pairs, or null when the reader may not read the merge finder. */
  pairs: DuplicateSuggestion[] | null;
};

/** `medicinesByIds` and `ndpsClassByMedicine` take at most `MAX_IDS` at once; the item master can hold more. */
async function chunked<T>(ids: readonly string[], read: (part: string[]) => Promise<Map<string, T>>): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  const all = [...new Set(ids)];
  for (let i = 0; i < all.length; i += MAX_IDS) for (const [k, v] of await read(all.slice(i, i + MAX_IDS))) out.set(k, v);
  return out;
}

/** `GET /pharmacy/office/item-quality?storeId=` — the chips and the rows behind them. */
export async function catalogueQuality(db: Db, actor: Actor, opts: { storeId?: string }, now: Date): Promise<CatalogueQuality> {
  if (actor.type !== "user" || !(await hasPermission(db, actor.id, ITEMS_APPROVE_PERMISSION, "hospital"))) {
    throw new PharmacyError("permission_denied", `the catalogue's data checks need ${ITEMS_APPROVE_PERMISSION} — the pharmacy in-charge or the materials head`, {
      lacking: [ITEMS_APPROVE_PERMISSION],
    });
  }
  const stores = (await listStores(db)).map((s) => ({ id: s.id, code: s.code, name: s.name }));
  const store = opts.storeId === undefined
    ? await findStoreByCode(db, OPD_PHARMACY_STORE_CODE).then((s) => (s === undefined ? undefined : { id: s.id, code: s.code, name: s.name }))
    : stores.find((s) => s.id === opts.storeId);
  if (store === undefined) throw new PharmacyError("store_missing", opts.storeId === undefined ? `no store ${OPD_PHARMACY_STORE_CODE}` : `no pharmacy store ${opts.storeId}`);

  // The items counted here: stock on hand at this store, and (at a counter) everything on sale.
  const [stocked, onSaleRows] = await Promise.all([
    db.select({ itemId: stockBalances.itemId, n: sql<string>`sum(${stockBalances.qtyOnHand})` }).from(stockBalances)
      .where(and(eq(stockBalances.resourceId, store.id), gt(stockBalances.qtyOnHand, 0))).groupBy(stockBalances.itemId),
    db.select({ itemId: pharmacySaleItems.itemId }).from(pharmacySaleItems).where(eq(pharmacySaleItems.active, true)),
  ]);
  const onHand = new Map(stocked.map((r) => [r.itemId, Number(r.n)]));
  const onSale = new Set(onSaleRows.map((r) => r.itemId));
  const wanted = new Set([...onHand.keys(), ...(COUNTER_STORES.includes(store.code) ? onSale : [])]);
  const rows: ItemRow[] = wanted.size === 0 ? [] : (await db.select().from(items)
    .where(and(anyOfText(items.id, [...wanted]), eq(items.class, "drug"), eq(items.active, true), sql`${items.mergedIntoItemId} is null`)))
    .sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));

  const ids = rows.map((r) => r.id);
  const medicineIds = rows.map((r) => r.formularyMedicineId).filter((m): m is string => m !== null);
  const [uoms, regs, meds, ndps, shelves, levels] = await Promise.all([
    uomsByItems(db, ids),
    regulationsInForce(db, ids, now),
    chunked<MedicineWithSalts>(medicineIds, (part) => medicinesByIds(db, part)),
    chunked<NdpsClass>(medicineIds, (part) => ndpsClassByMedicine(db, part)),
    shelfLocationsFor(db, store.id, ids),
    stockLevelsAt(db, store.id, ids),
  ]);

  const shown: QualityItem[] = rows.map((r) => {
    const packs = (uoms.get(r.id) ?? []).filter((u) => u.toBaseMultiplier > 1).map((u) => ({ uom: u.uom, multiplier: u.toBaseMultiplier }))
      .sort((a, b) => a.multiplier - b.multiplier);
    const counter = counterPackOf(uoms.get(r.id) ?? []);
    const med = r.formularyMedicineId === null ? undefined : meds.get(r.formularyMedicineId);
    const reg = regs.get(r.id);
    return {
      itemId: r.id, code: r.code, name: r.name, baseUom: r.baseUom,
      medicineId: r.formularyMedicineId, medicineName: med?.brandName ?? null,
      gstRateBps: r.gstRateBps, hsnCode: r.hsnCode, schedule: med?.scheduleFlag ?? null,
      storageClass: r.storageClass, ndpsClass: r.formularyMedicineId === null ? null : (ndps.get(r.formularyMedicineId) ?? null),
      packs, counterPack: counter === null ? null : { uom: counter.uom, multiplier: counter.toBaseMultiplier },
      mrpPaise: reg?.mrpDefaultPaise ?? null, mrpUom: reg?.mrpUom ?? null,
      shelf: shelves.get(r.id) ?? null, levels: levels.get(r.id) ?? null, onHandBase: onHand.get(r.id) ?? 0,
      onSale: onSale.has(r.id), pending: r.approvalState === "pending",
    };
  });

  const test: Record<Exclude<QualityCheckKey, "near_duplicates">, (i: QualityItem) => boolean> = {
    no_gst_slab: (i) => i.gstRateBps === null,
    no_hsn: (i) => (i.hsnCode ?? "").trim() === "",
    no_counter_pack: (i) => LOOSE_BASE_UNITS.includes(i.baseUom.toLowerCase()) && i.counterPack === null,
    no_schedule: (i) => i.schedule === null,
    ndps_storage_mismatch: (i) => (i.ndpsClass !== null && i.storageClass !== "narcotic") || (i.storageClass === "narcotic" && i.ndpsClass === null && i.schedule !== "X"),
    no_mrp: (i) => i.mrpPaise === null,
    no_shelf_location: (i) => i.shelf === null,
    no_min_max: (i) => i.levels === null,
  };
  const pairs = await hasPermission(db, actor.id, MERGE_PERMISSION, "hospital") ? (await findDuplicateItems(db, actor)).suggestions : null;
  const checks: QualityCheck[] = QUALITY_CHECKS.map((key) => {
    if (key === "near_duplicates") {
      const merged = [...new Set((pairs ?? []).map((p) => p.merged.id))];
      return { key, count: (pairs ?? []).length, itemIds: merged };
    }
    const hit = shown.filter(test[key]).map((i) => i.itemId);
    return { key, count: hit.length, itemIds: hit };
  });
  // Only the rows a chip lists travel: the shelf is hundreds of items, and most of them are complete.
  const listed = new Set(checks.flatMap((c) => (c.key === "near_duplicates" ? [] : c.itemIds)));
  return { store, stores, checks, items: shown.filter((i) => listed.has(i.itemId)), pairs };
}
