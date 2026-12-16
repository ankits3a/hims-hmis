---
issue: 1213
status: built
approved: 2026-12-16
---
# SPEC — The medicine search finds a drug by the words doctors type (#1213)

Status: APPROVED 2026-12-16 by the owner ("Yes to build #1213"). One rule was made stricter before the build, after a
measurement on the full catalogue: trigram similarity put cefatrizine (0.57) close behind cetirizine (0.62) for
"cetrizine", so "clearly closest" is now a count of letter changes and the two nearest names may both be shown.
BUILT 2026-12-16. As built: if any salt within reach of a misspelt word is on the look-alike list, nothing is corrected
(the search does not fall through to a farther name); and with no look-alike check registered, nothing is corrected.
A correction searches the salt's word the typed word was read as ("ondansetron", never "ondansetron hydrochloride"),
and that word is the one on the line. Measured on staging's full catalogue (75 searches, 2026-12-16): slowest 0.66 s,
none over 1 s; searches that worked before keep their first row. Known limit, for the owner: staging's look-alike list
(24 pairs) holds cetirizine, metformin, glimepiride, tramadol and azithromycin, so misspellings of those are never
corrected under this rule. Owner ruling the same day (decision 0110): a look-alike now blocks only when the word is
near both drugs of the pair, and D6 feeds a picked correction to the nickname pipeline. Both built.

## What

Every search of the drug catalogue (the doctor's consult, the desk scribe, the phone consult, and the pharmacy's own
searches) learns four rules. No model, always on.

1. **Synonyms.** A salt's stored other names count like its main name: "vitamin b12" finds cyanocobalamin products,
   "chlorpheniramine" finds chlorphenamine products. 3,258 salts carry such names today.
2. **One-letter words stick to their neighbour.** "pan d" is read as "pan-d" and finds Pan-D. "b complex" no longer finds
   amphotericin B lipid complex, and "vitamin c" no longer finds vitamin D3.
3. **Form words.** tab, t → tablet; cap → capsule; syp, syr, syrup, susp → oral liquids; inj → injection; drops, gtt →
   drops; oint → ointment; cream; gel. "syp calpol" lists Calpol's oral liquids. When nothing of that form matches, the
   search runs without the form word.
4. **Misspellings.** When a word of 5 or more letters is not part of any salt's name or stored names, and the search finds
   fewer than five products, the search also looks up the nearest salt names: at most 1 letter change away for a word of
   5 to 7 letters, at most 2 for a longer word. Up to two names are used, nearest first. Their products follow the exact
   matches, each group under the line "Spelled differently: cetirizine". It does not correct when the word is near
   both drugs of a look-alike pair (owner, 2026-12-16, decision 0110; the first rule refused any listed look-alike),
   and the doctor still picks the row. Brand names such as calpol, crocin and monte have no salt that
   close, so they are never corrected.

## Decisions (DECIDED, standard practice; no money or law)

- The order stays as today: names that start with the typed word first, then fewer components, then the rest. The OPD
  stock marks (#1142) and nickname rows keep working.
- A letter change is an insert, a delete or a swap of one letter for another (Levenshtein distance), read against the salt's
  whole name and against each word of it.
- The synonym rule reads the typed words without the form words and the strength ("vitamin b12 1000" reads "vitamin
  b12"), and searches the salt's own name with the strength put back.
- Not in this build: doctors' own short forms ("PCM", "MVI", "vitamin C" → ascorbic acid) come from the
  pharmacist-signed abbreviation list (#947 and its signing screen #946); this search reads that list once both land.
  Missing products (81 shelf lines, supplements, IV fluids) are data work: #1214.
- Each search keeps answering under 1 second on the full catalogue; measured on staging before merge (CI does not hold
  the full catalogue).

## Done means

- **D1** "vitamin b12" and "chlorpheniramine" each find the products whose salt carries that stored name.
- **D2** "pan d" and "pan-d" each list Pan-D first; "b complex" lists no amphotericin product.
- **D3** "syp calpol" lists only Calpol's oral liquids; "tab dolo" lists only Dolo tablets; a form word with no match of
  that form falls back to the search without it.
- **D4** "cetrizine" lists cetirizine products under the line "Spelled differently: cetirizine", after any product
  named Cetrizine; a word closest to a look-alike-listed salt is not corrected.
- **D6** (added 2026-12-16, decision 0110) A doctor's pick of a row under "Spelled differently" logs the typed word as a
  medicine word the catalogue did not answer, for the nickname pipeline; a pick from the ordinary rows logs nothing.
- **D5** Searches that work today keep their first row: paracetamol, dolo, augmentin, amox clav, montelukast
  levocetirizine, oflox oz, ondem.
