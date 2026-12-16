import { and, eq, sql } from "drizzle-orm";
import { formularyMedicines } from "../../kernel/db/schema";
import { escapeLike } from "../../kernel/search/text";
import { isStrength, nearestSalts, parseDoctorWords, phrasePattern, synonymSalts } from "./doctor-words";
import { isReviewedComponent } from "./moiety";
import type { Db } from "../../kernel/db/client";
import type { DoctorWords } from "./doctor-words";

/**
 * ═══ THE DRUG TYPEAHEAD — WHAT THE DOCTOR SEES AFTER THREE LETTERS ═══
 *
 * Owner, 2026-09-14: *"even though the doctor doesn't enable AI suggestion in the prescription tab,
 * auto complete will work if doctor starts to type drug name."* So this is the always-on half: no
 * model, no patient, no co-pilot switch — the hospital's own catalogue, matched on what was typed.
 *
 * ═══ IT REPLACED A `<select>` THAT WOULD HAVE SHIPPED THE WHOLE CATALOGUE ═══
 *
 * The screen used to load EVERY medicine into a dropdown. That was tolerable against a handful of
 * curated rows and became impossible the moment the owner's catalogue landed: 103,383 options on
 * every consult screen load. This comment used to say "a 15 MB payload, measured"; no field subset
 * reproduces that figure. The measured sizes are 57.3 MiB for the full rows and 37.0 MiB trimmed to
 * what the screen used, and the method is written beside the `medicines/search` route in
 * `formulary.controller.ts`. A typeahead is not a nicety here: it is what makes a catalogue this
 * size usable at all.
 *
 * ═══ HOW IT RANKS, AND WHY THE SALT IS IN THE `WHERE` ═══
 *
 * A doctor types `par` meaning a name that STARTS with it, so prefix matches come first. They also
 * type `clav` meaning Augmentin — a moiety, not a brand — so the join reaches the composition and
 * a salt match qualifies a row. Within each band, trigram similarity orders and the shorter name
 * wins ties: `Paracetamol Tablets IP 500mg` before `Paracetamol + Caffeine + Domperidone …`.
 *
 * `lower(brand_name) gin_trgm_ops` (migration 0085) is what keeps the anywhere-match off a
 * sequential scan of a hundred thousand rows on every keystroke.
 *
 * ═══ AND IT NEVER OFFERS A ROW THE SAFETY LAYER CANNOT READ ═══
 *
 * Both branches require a composition. The moiety branch did so already, by construction; the
 * brand-name branch did not, and could hand back one of the eight uncomposed rows. Picking one set
 * a `medicineId` that `getCoverage` counts as resolved while no check can fire on it — the exact
 * failure #186 refused to set the id for. The filter answers that instead of arguing with it.
 */
export type MedicineHit = {
  id: string;
  name: string;
  form: string;
  strength: string | null;
  /** The hospital's own catalogue code — `D0230`. Null on a branded row; only generics carry one. */
  code: string | null;
  routeClass: string;
  /**
   * The moieties, for the line under the name — and NEVER empty, because a row with no moiety is
   * not offered at all (`search.test.ts` S1). That is what lets the screen fill `medicineId` on a
   * pick: every id this route hands out is one the interaction, duplicate and allergy checks can
   * reason about. Measured on the imported catalogue, 8 of 103,383 active medicines are uncomposed.
   */
  salts: string[];
  /** True when the name itself starts with what was typed — the screen bolds that prefix. */
  prefix: boolean;
  /**
   * TRUE WHEN EVERY COMPONENT IS A MOIETY (phase 2, W9: `moiety.ts` says what that means, once).
   * False when at least one is still a release entry nobody has reviewed. Such a component carries no drug class
   * and no interaction pairs, so an allergy to "penicillins" or a warfarin interaction cannot fire
   * on it. The screen says so beside the name rather than letting the pick look as checked as any
   * other.
   *
   * Named `reviewed`, not `checked`: a curated moiety with no class and no pairs is reviewed, but
   * nothing has been checked against it either. The word claims only what is true.
   */
  reviewed: boolean;
  /**
   * #1213 — present only on a row found through a spelling correction: the salt name the typed word was read as
   * ("Cetirizine" for "cetrizine"). The doctor's field shows each such group under its own "Spelled differently" line.
   */
  respelled?: string;
};

/**
 * ═══ #1213 — THE SEARCH, READ THROUGH THE WORDS DOCTORS TYPE ═══
 *
 * `searchCore` below is the measured catalogue query, unchanged in its ranking. This reads the typed words first
 * (`doctor-words.ts`) and adds, in this order and only when each one fires:
 *   1. the form word's narrowing, dropped again when nothing of that form matches;
 *   2. the products of salts whose stored other names hold the typed words, after the direct matches;
 *   3. when the search found fewer than five products, the products of the nearest salt names to a misspelt word,
 *      marked `respelled`, after everything else.
 * A row appears once, at its first place. The page stays at `limit` rows.
 */
export async function searchMedicines(db: Db, query: string, limit = 10): Promise<MedicineHit[]> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const capped = Math.min(Math.max(limit, 1), 25);
  let words = parseDoctorWords(q);
  /* The words searched again as another text, keeping the form the search asked for at that moment. */
  const again = (text: string, form: string | null): Promise<MedicineHit[]> => searchCore(db, text, { ...parseDoctorWords(text), form }, capped);
  const rewrite = (misspelt: string, to: string): string => words.text.map((w) => (w === misspelt ? to : w)).join(" ");

  /*
    THE SPELLING LOOKUP STARTS WITH THE SEARCH, NOT AFTER IT. It reads only the salts table (about 40 ms) and answers
    nothing for any word a salt's name or stored name already holds, so for an ordinary search it costs one cheap
    query and runs no second catalogue search. For a real misspelling, its catalogue search then runs beside the
    first one instead of after it. Measured on the full catalogue: a correction took 0.85–1.09 s one step after
    another. Its rows are used only when the first search found fewer than five products, exactly as before.
  */
  const misspelt = words.tokens.find((t) => /^[a-z]{5,}$/.test(t));
  const startForm = words.form;
  const nearestP = misspelt === undefined ? Promise.resolve([]) : nearestSalts(db, misspelt);
  const correctedP = nearestP.then((list) => Promise.all(list.map((n) => again(rewrite(misspelt!, n.search), startForm))));
  /* Handled here so a failure of the first search never leaves these rejected and unobserved (Node ends the process
     on an unhandled rejection); each is still awaited, and still throws, below. */
  void nearestP.catch(() => undefined);
  void correctedP.catch(() => undefined);

  let direct = await searchCore(db, q, words, capped);
  if (direct.length === 0 && words.form !== null) {
    words = { ...words, form: null };
    direct = await searchCore(db, q, words, capped);
  }

  const out: MedicineHit[] = [...direct];
  const seen = new Set(out.map((h) => h.id));
  const add = (rows: readonly MedicineHit[], respelled?: string): void => {
    for (const r of rows) {
      if (out.length >= capped) return;
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(respelled === undefined ? r : { ...r, respelled });
    }
  };

  const strengths = words.text.filter(isStrength);
  const synonyms = out.length < capped ? await synonymSalts(db, words.text) : [];
  const [synonymRows, nearest, correctedFirst] = await Promise.all([
    Promise.all(synonyms.map((salt) => again([salt.toLowerCase(), ...strengths].join(" "), words.form))),
    nearestP,
    correctedP,
  ]);
  for (const rows of synonymRows) add(rows);
  if (direct.length < 5 && nearest.length > 0) {
    /* The form was dropped after the speculative search ran: search the corrected words again without it (rare). */
    const corrected = words.form === startForm ? correctedFirst : await Promise.all(nearest.map((n) => again(rewrite(misspelt!, n.search), words.form)));
    nearest.forEach((n, i) => { add(corrected[i] ?? [], n.label); });
  }
  return out;
}

/** The catalogue query itself: `words.tokens` AND-matched, `words.phrases` as word-bounded phrases, `words.form` over the form. */
async function searchCore(db: Db, q: string, words: DoctorWords, capped: number): Promise<MedicineHit[]> {

  /*
    ═══ A DOCTOR TYPES WHAT THEY MEAN, IN ANY ORDER: "para 500", "amox clav 625" ═══

    Until now this was ONE substring: `like '%para 500%'`. Measured against the real catalogue,
    `para 500` returned **0 rows** and `par 5` returned **0 rows**, because neither string appears
    anywhere in "Paracetamol 500 mg oral tablet" — the words are there, the phrase is not. A doctor
    who types the molecule and the strength, which is how a drug is said out loud, got nothing and
    had to guess what the field wanted instead.

    So the query is TOKENS, and every one of them must match — the AND a person means by typing two
    words.

    ═══ ONE TOKEN GETS THE INDEX: THE LONGEST ═══

    Only one predicate can drive the trigram index over 103,383 products, so the ANCHOR is the
    longest token — the one that narrows hardest — and it keeps the two indexed branches the
    UNION was built for (the comment below says why that union exists). The remaining tokens filter
    the rows that survive, which is cheap because the anchor has already cut the set.

    Length, not position: `500 para` and `para 500` are the same request, and a doctor who types
    the strength first should not fall off the index.

    ═══ THE OTHER TOKENS DO NOT SEE THE CODE, DELIBERATELY ═══

    Their haystack is the name, the strength and the form — NOT the catalogue code. `par 5` with the
    code included returned "Paracetamol 100 mg oral tablet" as its first row, because its code is
    `D9225` and that contains a `5`. A bare digit matching a catalogue code is noise dressed as a
    match. A doctor searching BY code types the whole code, which is then the longest token and is
    matched by the anchor branch, where codes belong.
  */
  const tokens = words.tokens;
  const anchor = tokens.reduce((a, b) => (b.length > a.length ? b : a), tokens[0] ?? q);
  const rest: string[] = [];
  let anchorTaken = false;
  for (const t of tokens) {
    if (!anchorTaken && t === anchor) { anchorTaken = true; continue; }
    rest.push(t);
  }
  /*
    ═══ A PERCENT SIGN IS A CHARACTER A DOCTOR TYPED, NOT AN INSTRUCTION ═══

    These went into LIKE unescaped. Measured on the real catalogue: `p_r` took **1,647 ms** and
    `par%` 426 ms, because `_` and `%` are LIKE's own wildcards — one stray keystroke turned the
    typeahead into a scan and kept doing it on every keystroke after. `escapeLike` is the helper
    this module already uses in `suggest.ts` and `mapping.ts`; this query never called it.
  */
  const safeAnchor = escapeLike(anchor);
  const like = `%${safeAnchor}%`;
  const starts = `${safeAnchor}%`;
  /*
    ═══ A WHOLE WORD BEATS AN ACCIDENT OF SPELLING ═══

    `ors` returned `Orsodic-SP` (diclofenac), `Orsofin-Plus` and `Orsimox CV` — brands that merely
    CONTAIN those three letters — while the actual oral rehydration salts sat below the fold.
    Measured, the cause was not the match but the RANKING: `Ors (glucose and potassium chloride
    and sodium chloride and sodium citrate)` starts with `ors` exactly as `Orsodic-SP` does, so the
    prefix test tied, and `salt_rank` then decided it — paracetamol's 4,866 products against the
    ORS salts' 126. The right drug lost to a bigger molecule's market share.

    So a match on a whole WORD outranks a match inside one, and it is placed above `salt_rank`
    because that is the tie it exists to break. `\m` and `\M` are Postgres's word boundaries.

    ═══ AND IT IS GATED, BECAUSE THE FIRST DRAFT OF IT BROKE `amox` ═══

    Placed unconditionally above `salt_rank`, this term put **Amoxapine** (an antidepressant, 14
    products) above **Amoxicillin** (3,830) for `amox` — because `Amox 50` carries the query as a
    WORD while `Amoxil` only starts with it. That is precisely the defect the ranking comment above
    was written to prevent, and the suite caught it.

    The two cases differ in one measurable way. `amox` is the beginning of a MOLECULE's name, so a
    doctor typing it means the molecule and market share is the right tie-break. `ors` is the
    beginning of no molecule in this formulary, so it can only be a product's name, and the word
    match is all there is to go on.

    So the term applies only when NO moiety name starts with the query. One boolean, computed once
    in the query itself.

    This is also why no abbreviation entry is needed for `ors`: the brand is in the release.
  */
  const word = `\\m${anchor.replace(/[.^$|()[\]{}*+?\\-]/g, "\\$&")}\\M`;
  /** Every remaining token must appear in the name, the strength or the form. */
  /*
    #1213 — beside every remaining token: each one-letter phrase over the name with its hyphens and spaces folded
    ("Pan-D" reads "pan d"), and the form a form word asked for.
  */
  const filters = [
    ...rest.map((t) => sql`lower(
        h.brand_name || ' ' || coalesce(h.strength_label, '') || ' ' || h.form
      ) like ${`%${escapeLike(t)}%`} escape '\\'`),
    ...words.phrases.map((p) => {
      const { likes, regex } = phrasePattern(p);
      /* CASE fixes the order: the two LIKEs rule out nearly every row before the regex runs. */
      return sql`(case when lower(h.brand_name) like ${likes[0]} escape '\\' or lower(h.brand_name) like ${likes[1]} escape '\\'
                       then lower(h.brand_name) ~ ${regex} else false end)`;
    }),
    ...(words.form === null ? [] : [sql`lower(h.form) ~ ${words.form}`]),
  ];
  const restFilter = filters.length === 0 ? sql`true` : sql.join(filters, sql` and `);

  /*
    ═══ THE MOIETY IS THE STRONGER SIGNAL, AND THE FIRST DRAFT PROVED IT ═══

    (Written here rather than inside the query below: a backtick in a comment INSIDE a tagged
    template literal closes the template. The compiler caught it; nothing else would have.)

    THE MOIETY THE MARKET IS BUILT AROUND OUTRANKS THE REST. Ranking "amox" on trigram similarity
    alone put Amoxapine — an antidepressant with 14 products — above Amoxicillin with 3,830,
    because the shorter word scores higher. A doctor typing three letters means the molecule the
    market is built around, so product_count (set by the catalogue import) breaks that tie.
    Computing it per keystroke instead costs two seconds over 142,759 composition rows: measured.

    Ranking on the NAME alone put `Parcar (cabergoline)` above paracetamol for `par` — it is shorter
    and trigram-similar — and `clav` never reached amoxicillin-clavulanate at all, because ten
    brands whose names merely begin "Clav" filled every slot. Both measured against the real
    catalogue, which is the only place a ranking can be judged.

    A doctor typing three letters is naming a MOLECULE far more often than a brand, so a row whose
    SALT starts with the query outranks one where only the label does; a generic (it carries a
    D-code) outranks a branded repackaging of the same molecule; and only then do similarity and
    brevity break ties.
  */
  /*
    ═══ TWO INDEXED BRANCHES, UNIONED — NOT ONE `OR` ═══

    The first draft matched the name OR the moiety in one predicate, and the plan showed what that
    costs: Postgres cannot use the trigram index for one arm of an OR whose other arm is a
    correlated EXISTS, so it sequentially scanned all 103,383 products (240 ms) and then all 142,759
    compositions inside the join. A UNION lets each branch take its own index, and the composition
    lookup now rides `formulary_medicine_salts_salt_idx`.

    The moiety names are resolved only for the rows that SURVIVE the limit — ten array_aggs instead
    of several thousand, which was the other half of the 575 ms.
  */
  /*
    ═══ A MOLECULE THE DOCTOR NAMED BEATS A BRAND THAT MERELY STARTS THE SAME WAY ═══

    Measured on the real catalogue: `met` returned "Methionine and paracetamol", "Metoclopramide
    and paracetamol", "Metacin (paracetamol)" and "Metalgin (paracetamol)" — four paracetamol
    products, and no metformin, metronidazole or metoprolol anywhere. 58 moieties begin with `met`,
    led by metformin hydrochloride's 1,272 products, but paracetamol's 4,866 let any brand merely
    SPELT met… outrank every one of them. The doctor named a molecule; the ranking answered with a
    brand coincidence.

    So a row whose own MOIETY begins with the query outranks one where only the label does, placed
    above `salt_rank` because market share is exactly what was drowning it.

    It is inert where it should be. For `amox` both amoxicillin and amoxapine qualify, so the tie
    falls through to `salt_rank` and S3 still holds. For `telma` and `ors` no moiety qualifies at
    all, so the brand ranking is untouched and S10 still holds.

    ═══ AND THEN THE SIMPLER PRODUCT WINS THE TIE ═══

    That alone was not enough. `met` then returned "Metoclopramide and paracetamol" combinations,
    which DO carry a met… moiety — and which inherit paracetamol's 4,866 through `salt_rank`, so
    they still buried pure metformin. A doctor who names one molecule is asking for that molecule,
    not for it packaged with another, so the row with FEWER moieties wins the tie before market
    share is consulted.

    This is the one idea worth taking from the other model's "purity shield", and it is worth
    taking narrowly: it is a TIE-BREAK under an explicit molecule match, not a blanket penalty on
    combinations. `amox clav 625` still reaches its two-moiety product, because both of its tokens
    have to match in the first place.
  */
  /*
    ═══ THE RELEASE'S BOILERPLATE IS NOT PART OF THE DRUG'S NAME ═══

    4,921 active products — 4.8% of the catalogue — are named "Product containing precisely
    amoxicillin 500 milligram and clavulanic acid …". The lead-in is the terminology's, not the
    drug's, and it starts with a P, so the prefix test could never fire for any of them however
    exactly a doctor typed the molecule.

    Measured: `amox clav` returned the 800 mg, the 250 mg, the 875 mg and seven more, and NOT ONE
    of the 1,787 rows carrying amoxicillin 500 + clavulanic acid 125 — the commonest strength
    dispensed in India, and the one the trade calls 625. They were not missing from the catalogue;
    they were behind a phrase nobody types.

    So the prefix and whole-word tests read the name with that lead-in removed. Nothing else is
    touched: the stored value, the displayed name and every other rank term are unchanged.
  */
  /*
    ═══ A RANK TERM THAT RUNS ONCE PER ROW IS A TABLE SCAN WEARING A DISGUISE ═══

    The first draft of these terms — the moiety-prefix test and the component count — ran as
    correlated subqueries over every candidate row, before the limit. Measured against
    `origin/main` on the real catalogue, that cost:

        am   950 ms -> 2,200 ms        me   375 ms -> 1,680 ms        500  280 ms -> 1,570 ms

    which is the very thing the note above already records paying for once: the moiety names are
    resolved only for rows that SURVIVE the limit, "ten array_aggs instead of several thousand".
    A rank term deserves the same discipline as a projection.

    A SHORTLIST was tried first and was wrong: ranked on the cheap keys alone, the rows these terms
    exist to PROMOTE never reached the stage that would have promoted them — `met` went back to
    metoclopramide and `ors` to Orsopan, on the real catalogue, while every fixture test still
    passed. A cheap pre-rank cannot pre-rank by the thing it is too cheap to know.

    So the terms are made cheap instead. Both become SETS, computed once and hash-joined: the
    medicines carrying a moiety that starts with the query, and the component count per candidate.
    Same answers as the correlated form, one pass each.
  */
  const res = await db.execute(sql`
    with intent as (
      select exists (
        select 1 from formulary_salts s where s.active and lower(s.name) like ${starts}
      ) as molecule
    ),
    hits as (
      select m.id, m.brand_name, m.form, m.strength_label, m.code, m.route_class, m.salt_rank
        from formulary_medicines m
       where m.active
         and (lower(m.brand_name) like ${like} escape '\\'
              or lower(coalesce(m.code, '')) like ${starts} escape '\\')
         and exists (select 1 from formulary_medicine_salts l where l.medicine_id = m.id)
      union
      select m.id, m.brand_name, m.form, m.strength_label, m.code, m.route_class, m.salt_rank
        from formulary_medicines m
       where m.active
         and exists (
           select 1 from formulary_medicine_salts l
             join formulary_salts s on s.id = l.salt_id
            where l.medicine_id = m.id and lower(s.name) like ${like} escape '\\'
         )
    ),
    candidates as (
      /* The cheap keys — the two that PROMOTE (whole word, prefix) and the three that order what
         is left — decide which 1,000 go forward. The first shortlist ranked on market share alone
         and dropped the very rows the expensive terms exist to raise; these two cost nothing and
         are exactly the ones that were missing. 1,000 is forty times the largest page this route
         returns. */
      select h.*, regexp_replace(lower(h.brand_name), '^product containing precisely ', '') as plain_name
        from hits h where ${restFilter}
       order by (case when (select molecule from intent) then false
                       else regexp_replace(lower(h.brand_name), '^product containing precisely ', '') ~ ${word} end) desc,
                (regexp_replace(lower(h.brand_name), '^product containing precisely ', '') like ${starts} escape '\\') desc,
                h.salt_rank desc,
                (h.code is not null) desc,
                length(h.brand_name) asc
       limit 1000
    ),
    /* The medicines carrying a moiety that STARTS with the query — one set, hash-joined, rather
       than a correlated exists() per candidate row. */
    moiety_hits as (
      select distinct l.medicine_id
        from formulary_medicine_salts l join formulary_salts s on s.id = l.salt_id
       where s.active and lower(s.name) like ${starts} escape '\\'
         and l.medicine_id in (select id from candidates)
    ),
    /* How many components each candidate has — one grouped pass over the candidates' rows. */
    counts as (
      select l.medicine_id, count(*) as n
        from formulary_medicine_salts l
       where l.medicine_id in (select id from candidates)
       group by l.medicine_id
    ),
    ranked as (
      select c.*, coalesce(k.n, 1) as salt_count, (mh.medicine_id is not null) as moiety_prefix
        from candidates c
        left join counts k on k.medicine_id = c.id
        left join moiety_hits mh on mh.medicine_id = c.id
       order by (case when (select molecule from intent) then false
                       else c.plain_name ~ ${word} end) desc,
                (c.plain_name like ${starts} escape '\\') desc,
                (mh.medicine_id is not null) desc,
                coalesce(k.n, 1) asc,
                c.salt_rank desc,
                (c.code is not null) desc,
                similarity(lower(c.brand_name), ${q}) desc,
                length(c.plain_name) asc,
                c.brand_name asc
       limit ${capped}
    )
    select r.*,
           coalesce(
             (select array_agg(s.name order by s.name)
                from formulary_medicine_salts l join formulary_salts s on s.id = l.salt_id
               where l.medicine_id = r.id),
             '{}'
           ) as salts,
           (lower(r.brand_name) like ${starts}) as prefix,
           not exists (select 1 from formulary_medicine_salts l join formulary_salts s on s.id = l.salt_id
                        where l.medicine_id = r.id and not ${isReviewedComponent(sql`s`)}) as reviewed
      from ranked r
     order by (case when (select molecule from intent) then false
                     else r.plain_name ~ ${word} end) desc,
              (r.plain_name like ${starts}) desc,
              r.moiety_prefix desc,
              r.salt_count asc,
              r.salt_rank desc,
              (r.code is not null) desc,
              length(r.plain_name) asc
  `);

  return res.rows.map((r) => ({
    id: String(r["id"]),
    name: String(r["brand_name"]),
    form: String(r["form"]),
    /* `10 mg/` is how 70,980 rows arrive — a denominator the bundle never filled in. The trailing
       slash is noise on a doctor's screen, and stripping it here keeps the stored value untouched. */
    strength: r["strength_label"] === null ? null : String(r["strength_label"]).replace(/\/\s*$/, "").trim() || null,
    code: r["code"] === null ? null : String(r["code"]),
    routeClass: String(r["route_class"]),
    salts: Array.isArray(r["salts"]) ? (r["salts"] as unknown[]).map(String) : [],
    prefix: r["prefix"] === true,
    reviewed: r["reviewed"] === true,
  }));
}

/**
 * Owner 2026-10-04 — the rows whose brand STARTS with `prefix`, for a vendor's price-list import (the pharmacy's
 * `price-list-import.ts`). `searchMedicines` ranks generics and short names first, so a short brand ("Pan") is
 * buried under "Pantoprazole", "Panz", "Panto"; this is the plain prefix read, active rows only, bounded.
 */
export async function medicinesByBrandPrefix(db: Db, prefix: string, limit = 400): Promise<{ id: string; name: string; form: string; strength: string | null; code: string | null; routeClass: string }[]> {
  const p = prefix.trim();
  if (p.length < 2) return [];
  return db.select({ id: formularyMedicines.id, name: formularyMedicines.brandName, form: formularyMedicines.form, strength: formularyMedicines.strengthLabel, code: formularyMedicines.code, routeClass: formularyMedicines.routeClass })
    // `lower(brand_name) like` — not `ilike` — so the trigram index on lower(brand_name) answers it: 9 ms, not 120 ms,
    // on the 103k-row catalogue, which a 200-row price list asks up to six times a row.
    .from(formularyMedicines).where(and(eq(formularyMedicines.active, true), sql`lower(${formularyMedicines.brandName}) like ${`${escapeLike(p.toLowerCase())}%`}`)).limit(Math.min(Math.max(limit, 1), 400));
}

