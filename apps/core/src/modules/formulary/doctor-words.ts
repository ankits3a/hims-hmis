import { sql } from "drizzle-orm";
import { escapeLike } from "../../kernel/search/text";
import type { Db } from "../../kernel/db/client";

/**
 * ═══ #1213 — THE WORDS DOCTORS TYPE, READ BEFORE THE CATALOGUE IS SEARCHED ═══
 *
 * Owner, 2026-12-16: find a drug by the words doctors and pharmacists actually type. Measured on the full catalogue
 * (103,383 medicines, 64 searches on staging): molecule, generic and brand names already worked; four kinds of words
 * did not. This file reads them, with rules only — no model, nothing learned, nothing that can drift:
 *
 *   1. FORM WORDS. "syp calpol" returned nothing: "syp" is in no product's name or form. tab, cap, syp, inj, drops,
 *      oint, cream and gel now narrow by FORM instead of being searched as text. When nothing of that form matches,
 *      the search runs without the form word (`search.ts`).
 *   2. ONE-LETTER WORDS. "pan d" returned plain pantoprazole, "b complex" amphotericin B lipid complex and "vitamin c"
 *      vitamin D3, because a single letter appears in nearly every name. A one-letter word now sticks to the word
 *      next to it as one phrase, with a hyphen or a space ("pan d" = "pan-d").
 *   3. STORED SYNONYMS. 3,258 salts carry other names ("Vitamin B12" for cyanocobalamin, "Chlorpheniramine" for
 *      chlorphenamine) that the search box never read (`synonymSalts`).
 *   4. MISSPELLINGS. "cetrizine" found only two products that carry that spelling (`nearestSalts`).
 *
 * Each rule adds at most one small query, over the salts table (3,283 rows), never over the hundred thousand products.
 */

/** Oral liquids as a doctor in India says "syp": syrups, suspensions, oral solutions and the dry syrups. */
const LIQUID = "oral (syrup|suspension|solution)|powder for oral suspension|granules for oral suspension";
/** A typed form word and the catalogue forms it means, as a Postgres regex over `lower(form)`. */
const FORM_WORDS: Readonly<Record<string, string>> = {
  t: "tablet", tab: "tablet", tabs: "tablet", tablet: "tablet", tablets: "tablet",
  cap: "capsule", caps: "capsule", capsule: "capsule", capsules: "capsule",
  syp: LIQUID, syr: LIQUID, syrup: LIQUID, susp: LIQUID, suspension: LIQUID,
  inj: "injection|infusion", injection: "injection|infusion",
  drops: "drops", drop: "drops", gtt: "drops",
  oint: "ointment", ointment: "ointment",
  cream: "cream", gel: "gel",
};

/** A strength as typed: 500, 0.5, 650mg, 10/325, 2%. Kept out of the synonym phrase, put back after it. */
const STRENGTH = /^\d+([.,/]\d+)*(mg|mcg|g|ml|iu|%)?$/;

export type DoctorWords = {
  /** The words searched as text: every typed word except form words and the one-letter words in `phrases`. */
  tokens: string[];
  /** A one-letter word with its neighbour ("pan d", "b complex"), matched as a phrase over the name. */
  phrases: string[];
  /** The form regex a form word asked for, or null. */
  form: string | null;
  /** The typed words without form words, as typed — what the synonym rule reads. */
  text: string[];
};

export function parseDoctorWords(q: string): DoctorWords {
  const raw = q.trim().toLowerCase().split(/\s+/).filter((t) => t !== "");
  const formWord = raw.find((t) => FORM_WORDS[t] !== undefined);
  const nonForm = raw.filter((t) => FORM_WORDS[t] === undefined);
  // A search that is ONLY form words ("tab") is searched as typed: there is nothing left to narrow.
  const useForm = formWord !== undefined && nonForm.length > 0;
  const words = useForm ? nonForm : raw;

  const tokens: string[] = [];
  const phrases: string[] = [];
  words.forEach((t, i) => {
    if (words.length > 1 && /^[a-z]$/.test(t)) {
      const prev = tokens[tokens.length - 1];
      const next = words.slice(i + 1).find((w) => !/^[a-z]$/.test(w));
      const with_ = prev ?? next;
      if (with_ !== undefined) { phrases.push(prev !== undefined ? `${prev} ${t}` : `${t} ${with_}`); return; }
    }
    tokens.push(t);
  });
  if (tokens.length === 0) return { tokens: words, phrases: [], form: useForm ? FORM_WORDS[formWord] ?? null : null, text: words };
  return { tokens, phrases, form: useForm ? FORM_WORDS[formWord] ?? null : null, text: words };
}

/**
 * A phrase as the two cheap LIKE patterns that must hold first (joined by a space, or by a hyphen), and the
 * word-bounded regex that decides, with spaces and hyphens between the words alike: "pan d" → `%pan d%`, `%pan-d%`,
 * `\mpan[[:space:]-]+d\M`. Measured on the full catalogue: folding every name with `regexp_replace` before the regex
 * took "pan d" from 0.3 s to 1.0 s; the LIKE pair rules out nearly every row before any regex runs.
 */
export function phrasePattern(phrase: string): { likes: [string, string]; regex: string } {
  const words = phrase.toLowerCase().split(/[\s-]+/).filter((w) => w !== "");
  const re = (w: string): string => w.replace(/[.^$|()[\]{}*+?\\]/g, "\\$&");
  return {
    likes: [`%${words.map(escapeLike).join(" ")}%`, `%${words.map(escapeLike).join("-")}%`],
    regex: `\\m${words.map(re).join("[[:space:]-]+")}\\M`,
  };
}

export const isStrength = (w: string): boolean => STRENGTH.test(w);

/**
 * The salts whose stored OTHER names hold the typed words, when the salt's own name does not: "vitamin b12" →
 * Cyanocobalamin, "chlorpheniramine" → Chlorphenamine. The strength is left out of the phrase ("vitamin b12 1000"
 * reads "vitamin b12"); the caller puts it back. Largest market first, at most three.
 */
export async function synonymSalts(db: Db, text: readonly string[]): Promise<string[]> {
  const phrase = text.filter((w) => !isStrength(w)).join(" ").trim();
  if (phrase.length < 4) return [];
  const like = `%${escapeLike(phrase)}%`;
  const res = await db.execute<{ name: string }>(sql`
    select s.name from formulary_salts s
     where s.active
       and lower(s.name) not like ${like} escape '\\'
       and exists (select 1 from jsonb_array_elements_text(s.aliases) a where lower(a) like ${like} escape '\\')
     order by s.product_count desc, s.name
     limit 3
  `);
  return res.rows.map((r) => String(r.name));
}

/**
 * ═══ THE LOOK-ALIKE CHECK IS OPD'S, REGISTERED HERE ═══
 *
 * The look-alike list (`opd_lasa_pairs`) is OPD's table and OPD's rule (`lasaPartner`), and OPD imports this module,
 * not the other way round — so OPD REGISTERS the check at module init (`registerOpdLookAlikeCheck`), the shape of
 * `registerNicknameLookup`. WITHOUT IT NOTHING IS CORRECTED: a spelling correction towards a drug the hospital lists
 * as a look-alike is exactly the error the list exists to prevent, so no check means no correction.
 */
/**
 * The look-alike PARTNERS of the given salt names, by name ("sertraline" for Cetirizine): one read of the list for all
 * of them, a partner per name that has one. Empty when none of them is on the list.
 */
export type LookAlikeCheck = (db: Db, saltNames: readonly string[]) => Promise<string[]>;
let lookAlike: LookAlikeCheck | null = null;

/** Keyed by being the only one: a second registration REPLACES the first. Returns the un-register, for a suite. */
export function registerLookAlikeCheck(fn: LookAlikeCheck): () => void {
  lookAlike = fn;
  return () => { if (lookAlike === fn) lookAlike = null; };
}

/**
 * ═══ OWNER 2026-12-16 (decision 0110): A LOOK-ALIKE BLOCKS ONLY WHEN THE TYPED WORD IS NEAR BOTH ═══
 *
 * The first rule refused any correction towards a listed look-alike. Measured on staging, that list (24 pairs) holds
 * cetirizine, metformin, glimepiride, tramadol and azithromycin, so the commonest misspellings were never helped. The
 * danger the list guards against is a word that could be EITHER drug of a pair. So the correction stops only when a
 * candidate's look-alike partner is also near what was typed, within one letter change more than the correction
 * itself may use: "hydroxizine" is 1 from hydroxyzine and 3 from its partner hydralazine, so it is not corrected;
 * "metfromin" is 2 from metformin and far from metronidazole, so it is. A partner is read as a whole name and as each
 * of its words.
 */
export function lookAlikeBlocks(word: string, reach: number, partners: readonly string[]): boolean {
  return partners.some((p) => {
    const lower = p.toLowerCase();
    const parts = [lower, ...lower.split(/[^a-z]+/).filter((w) => w.length >= 4)];
    return parts.some((part) => letterChanges(word, part) <= reach + 1);
  });
}

/** Letter changes between two words: inserts, deletes and swaps of one letter for another. */
export function letterChanges(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * ═══ A MISSPELT SALT: THE NEAREST NAMES, NEVER A LOOK-ALIKE ═══
 *
 * Only for a word of 5 or more letters that is part of NO salt's name or stored names (a brand is not a misspelling:
 * calpol, crocin and monte have no salt within reach). "Nearest" is a count of letter changes, at most 1 for a word of
 * 5 to 7 letters and 2 for a longer one, read against the salt's whole name and each of its words. Measured on the
 * catalogue first: trigram similarity put cefatrizine (0.57) right behind cetirizine (0.62) for "cetrizine", so a
 * similarity margin would have refused the commonest case; letter changes rank them 1 and 2, and both may be shown,
 * each under its own line. At most two names, nearest first, then the larger market. A listed look-alike whose
 * partner is also near the typed word means no correction at all (`lookAlikeBlocks`).
 */
export type NearestSalt = {
  /** The salt's word the typed word was read as, as the catalogue spells it ("Ondansetron"): the line the doctor sees. */
  label: string;
  /** The same word, lower case: what is searched. Never the salt's whole name: "ondansetron hydrochloride" would
   *  search "hydrochloride", which thousands of products carry (measured: 1.09 s). */
  search: string;
};

export async function nearestSalts(db: Db, word: string): Promise<NearestSalt[]> {
  if (lookAlike === null || !/^[a-z]{5,}$/.test(word)) return [];
  const like = `%${escapeLike(word)}%`;
  const known = await db.execute<{ hit: boolean }>(sql`
    select exists (
      select 1 from formulary_salts s
       where s.active and (lower(s.name) like ${like} escape '\\'
             or exists (select 1 from jsonb_array_elements_text(s.aliases) a where lower(a) like ${like} escape '\\'))
    ) as hit
  `);
  if (known.rows[0]?.hit === true) return [];

  const reach = word.length >= 8 ? 2 : 1;
  const res = await db.execute<{ name: string; product_count: number }>(sql`
    select s.name, s.product_count from formulary_salts s
     where s.active and greatest(similarity(lower(s.name), ${word}), word_similarity(${word}, lower(s.name))) >= 0.3
     order by greatest(similarity(lower(s.name), ${word}), word_similarity(${word}, lower(s.name))) desc
     limit 25
  `);
  const near = res.rows
    .map((r) => {
      const name = String(r.name);
      const parts = [name, ...name.split(/[^A-Za-z]+/).filter((p) => p.length >= 4)];
      const best = parts
        .map((p) => ({ label: p, d: letterChanges(word, p.toLowerCase()) }))
        .sort((a, b) => a.d - b.d || a.label.length - b.label.length)[0]!;
      return { name, label: best.label, search: best.label.toLowerCase(), count: Number(r.product_count), d: best.d };
    })
    .filter((x) => x.d <= reach)
    .sort((a, b) => a.d - b.d || b.count - a.count || (a.search < b.search ? -1 : 1));
  if (near.length === 0) return [];
  if (lookAlikeBlocks(word, reach, await lookAlike(db, near.map((x) => x.name)))) return [];
  const out: NearestSalt[] = [];
  for (const x of near) {
    if (out.length === 2) break;
    if (!out.some((n) => n.search === x.search)) out.push({ label: x.label, search: x.search });
  }
  return out;
}
