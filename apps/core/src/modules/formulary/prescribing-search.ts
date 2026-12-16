import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { Db } from "../../kernel/db/client";
import { escapeLike } from "../../kernel/search/text";
import { isReviewedComponent } from "./moiety";
import { searchMedicines } from "./search";
import type { MedicineHit } from "./search";

/**
 * ═══ THE MEDICINE SEARCH A PRESCRIBER TYPES INTO — THE CATALOGUE'S ANSWER, PLUS A LEARNED NICKNAME ═══
 *
 * Decisions 0051 and 0055; owner, 2026-10-08: "switch ON medicine nicknames."
 *
 * `searchMedicines` answers from the catalogue's own names. A doctor who types "pan forty" gets
 * nothing from it. When the OPD module has learned what that nickname means (`cds_aliases`, state
 * 'suggestion' or 'trusted'), this adds THAT ONE medicine to the answer, marked `alias`, so the
 * screen can say "nickname" beside the product's full name. Nothing is picked for the doctor.
 *
 *   trusted    — earned by doctors' own use: the first row.
 *   suggestion — two models agreed and the rules passed, nobody has used it yet: after the rows
 *                whose NAME starts with what was typed, before the rest.
 *
 * THE FORMULARY DOES NOT KNOW THE OPD MODULE. Nicknames are OPD's table and OPD's rules, and OPD
 * imports this module, not the other way round — so OPD REGISTERS its lookup here at module init
 * (`registerNicknameLookup`, the shape of `registerConsultStartGuard`). With nothing registered, or
 * with a lookup that answers null — which is what it answers whenever `ALIAS_PIPELINE_ENABLED` is
 * off — this function returns exactly what `searchMedicines` returned: the same rows, the same
 * order, no extra key on any of them.
 *
 * Only prescribing screens ask through here (the web consult and desk scribe with `for=rx`, the
 * phone consult's own route). The pharmacy's and the formulary office's searches do not.
 */
export type NicknameMark = {
  /** The nickname's own id — what a tap or a cross on this row is counted against. */
  id: string;
  state: "suggestion" | "trusted";
  /** A look-alike name exists: the screen asks for a second tap before taking the pick. */
  lasaGuard: boolean;
};
/**
 * #1142 — what the OPD pharmacy can do with this medicine, in one word: it can sell it (`in_stock`), it can sell
 * it but is at or below its reorder level (`low`), it carries it and has none to sell (`out`), it does not carry
 * it (`not_stocked`). Absent on every row while no shelf is registered or the pharmacy is not open.
 */
export type ShelfMark = "in_stock" | "low" | "out" | "not_stocked";
export type PrescribingHit = MedicineHit & { alias?: NicknameMark; shelf?: ShelfMark };

export type NicknameLookup = (db: Db, query: string) => Promise<{ medicineId: string; mark: NicknameMark } | null>;

let lookup: NicknameLookup | null = null;

/** Keyed by being the only one: a second registration REPLACES the first. Returns the un-register, for a suite. */
export function registerNicknameLookup(fn: NicknameLookup): () => void {
  lookup = fn;
  return () => { if (lookup === fn) lookup = null; };
}

/**
 * One catalogue row in the shape `searchMedicines` returns it — the same columns, the same reading
 * of the strength and of `reviewed`. Null for an unknown, inactive or uncomposed medicine: a row no
 * safety check can read is never offered (`search.ts`, "never offers a row the safety layer cannot read").
 */
export async function medicineHitById(db: Db, id: string): Promise<MedicineHit | null> {
  const res = await db.execute(sql`
    select m.id, m.brand_name, m.form, m.strength_label, m.code, m.route_class,
           (select array_agg(s.name order by s.name) from formulary_medicine_salts l join formulary_salts s on s.id = l.salt_id where l.medicine_id = m.id) as salts,
           not exists (select 1 from formulary_medicine_salts l join formulary_salts s on s.id = l.salt_id
                        where l.medicine_id = m.id and not ${isReviewedComponent(sql`s`)}) as reviewed
      from formulary_medicines m
     where m.id = ${id} and m.active
  `);
  const r = res.rows[0];
  if (r === undefined || !Array.isArray(r["salts"]) || r["salts"].length === 0) return null;
  return {
    id: String(r["id"]), name: String(r["brand_name"]), form: String(r["form"]),
    strength: r["strength_label"] === null ? null : String(r["strength_label"]).replace(/\/\s*$/, "").trim() || null,
    code: r["code"] === null ? null : String(r["code"]), routeClass: String(r["route_class"]),
    salts: (r["salts"] as unknown[]).map(String), prefix: false, reviewed: r["reviewed"] === true,
  };
}

/** The catalogue's answer plus a learned nickname's row (decisions 0051/0055), before the shelf has a say. */
async function withNickname(db: Db, query: string, limit: number): Promise<PrescribingHit[]> {
  const hits: PrescribingHit[] = await searchMedicines(db, query, limit);
  if (lookup === null) return hits;
  const found = await lookup(db, query);
  if (found === null) return hits;

  const already = hits.findIndex((h) => h.id === found.medicineId);
  const base = already === -1 ? await medicineHitById(db, found.medicineId) : (hits[already] ?? null);
  if (base === null) return hits;
  const row: PrescribingHit = { ...base, alias: found.mark };
  const rest = hits.filter((h) => h.id !== found.medicineId);
  if (found.mark.state === "trusted") return [row, ...rest];
  /* After the names that START with what was typed; where the catalogue already ranked it higher, it keeps that place. */
  const exact = rest.findIndex((h) => !h.prefix);
  const at = exact === -1 ? rest.length : exact;
  const place = already === -1 ? at : Math.min(already, at);
  return [...rest.slice(0, place), row, ...rest.slice(place)];
}

/**
 * ═══ #1142 — THE OPD PHARMACY'S SHELF IN THE DOCTOR'S LIST ═══
 *
 * Owner, 2026-11-29: one register of drugs and their stock, used by the doctor and the pharmacy alike. The
 * doctor still searches the whole catalogue by brand or salt; what changes is that the medicines the OPD
 * pharmacy can hand over come FIRST, and every row says, in a word, what the pharmacy can do with it.
 *
 * THE FORMULARY DOES NOT KNOW THE PHARMACY, exactly as it does not know OPD's nicknames: the pharmacy imports
 * this module, so the pharmacy REGISTERS its read here at module init (`registerPrescribingShelf`). The read
 * answers null when the pharmacy is not open (no OPD store, nothing on sale) — the "unknown is not zero" rule
 * of the line's stock count — and then this search answers exactly what it answered before #1142.
 *
 * Its map holds a mark for every medicine on the shelf AND for every id asked about (a catalogue row the shelf
 * does not carry is `not_stocked`). The shelf is hundreds of medicines, not the catalogue's hundred thousand,
 * which is what keeps one read per keystroke cheap.
 */
export type ShelfLookup = (db: Db, medicineIds: readonly string[]) => Promise<ReadonlyMap<string, ShelfMark> | null>;

let shelfLookup: ShelfLookup | null = null;

/** Keyed by being the only one: a second registration REPLACES the first. Returns the un-register, for a suite. */
export function registerShelfLookup(fn: ShelfLookup): () => void {
  shelfLookup = fn;
  return () => { if (shelfLookup === fn) shelfLookup = null; };
}

const sells = (m: ShelfMark | undefined): boolean => m === "in_stock" || m === "low";

/**
 * The medicines among `among` (the shelf's sellable ones) whose brand name, strength or salt holds EVERY typed
 * word — the AND a doctor means by typing two words, as in `searchMedicines`. This is how Calpol 500 reaches a
 * doctor who typed "paracetamol" while twelve "Paracetamol …" products fill the catalogue's own top rows.
 * Schedule X never joins; an uncomposed product never does either (no check could read it).
 */
async function shelfMatches(db: Db, query: string, among: readonly string[], limit: number): Promise<PrescribingHit[]> {
  const words = query.trim().toLowerCase().split(/\s+/).filter((w) => w !== "");
  if (words.length === 0 || among.length === 0) return [];
  const each: SQL[] = words.map((w) => {
    const like = `%${escapeLike(w)}%`;
    return sql`(lower(m.brand_name || ' ' || coalesce(m.strength_label, '')) like ${like}
               or exists (select 1 from formulary_medicine_salts l join formulary_salts s on s.id = l.salt_id
                           where l.medicine_id = m.id and lower(s.name) like ${like}))`;
  });
  const starts = `${escapeLike(query.trim().toLowerCase())}%`;
  const res = await db.execute(sql`
    select m.id, m.brand_name, m.form, m.strength_label, m.code, m.route_class,
           lower(m.brand_name) like ${starts} as prefix,
           (select array_agg(s.name order by s.name) from formulary_medicine_salts l join formulary_salts s on s.id = l.salt_id where l.medicine_id = m.id) as salts,
           not exists (select 1 from formulary_medicine_salts l join formulary_salts s on s.id = l.salt_id
                        where l.medicine_id = m.id and not ${isReviewedComponent(sql`s`)}) as reviewed
      from formulary_medicines m
     where m.id = any(${sql.param([...among])}::text[])
       and m.active
       and coalesce(m.schedule_flag, '') <> 'X'
       and ${sql.join(each, sql` and `)}
     order by (lower(m.brand_name) like ${starts}) desc, length(m.brand_name), m.brand_name
     limit ${limit}
  `);
  return res.rows
    .filter((r) => Array.isArray(r["salts"]) && r["salts"].length > 0)
    .map((r) => ({
      id: String(r["id"]), name: String(r["brand_name"]), form: String(r["form"]),
      strength: r["strength_label"] === null ? null : String(r["strength_label"]).replace(/\/\s*$/, "").trim() || null,
      code: r["code"] === null ? null : String(r["code"]), routeClass: String(r["route_class"]),
      salts: (r["salts"] as unknown[]).map(String), prefix: r["prefix"] === true, reviewed: r["reviewed"] === true,
    }));
}

export async function searchMedicinesForPrescribing(db: Db, query: string, limit = 10): Promise<PrescribingHit[]> {
  const hits = await withNickname(db, query, limit);
  if (shelfLookup === null) return hits;
  const marks = await shelfLookup(db, hits.map((h) => h.id));
  if (marks === null) return hits;

  /* Shelf medicines that match what was typed and that the catalogue's own rows did not bring. */
  const known = new Set(hits.map((h) => h.id));
  const selling = [...marks].filter(([id, m]) => sells(m) && !known.has(id)).map(([id]) => id);
  const extra = await shelfMatches(db, query, selling, limit);

  /*
    What the shelf can sell first — the catalogue's rows in the catalogue's order, then the shelf's own
    matches — then every other row in the order it already had. A stable split: nothing else is re-ranked.
  */
  const marked: PrescribingHit[] = [...hits, ...extra].map((h) => ({ ...h, shelf: marks.get(h.id) ?? "not_stocked" }));
  const ordered = [...marked.filter((h) => sells(h.shelf)), ...marked.filter((h) => !sells(h.shelf))];
  const kept = ordered.slice(0, limit);
  /* A nickname row is the hospital's learned answer to exactly what was typed: never cut by the shelf's rows. */
  const nick = ordered.find((h) => h.alias !== undefined);
  if (nick !== undefined && !kept.includes(nick) && kept.length > 0) kept[kept.length - 1] = nick;
  return kept;
}
