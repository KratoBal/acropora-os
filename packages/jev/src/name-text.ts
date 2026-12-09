/**
 * THE TEXT OF A NAME, BEFORE IT IS COMPARED (card 2c24953c, task os-nev-lathatatlan-karakter): the one cleaning every NAME-based pairing of a product starts with.
 *
 * Four product names carry a zero-width space (U+200B), one a no-break space (U+00A0) and 84 a double space (polip's measurement of the 1889 names,
 * 2026-09-04). The four zero-width ones are all the web shop's line-break hint after a hyphen (`PlanktonPlus Phyto-<ZWSP>Mix 1000 ml`, `Tropic Marin
 * Elimi-<ZWSP>Aiptas 50 ml`), but a supplier's price list or invoice line can carry the same character ANYWHERE, between a number and its unit
 * (`500<ZWSP>ml`: the size is then not read) or inside a word (`Aqua<ZWSP>forest`: two tokens instead of one brand). The pairers split a name into words
 * and read its sizes with patterns that do not treat the invisible characters as anything, so a name that LOOKS the same on the screen gave another answer.
 *
 * What it does, and no more: the invisible FORMAT characters (Unicode Cf: the zero-width space, non-joiner and joiner U+200B/C/D, the word joiner U+2060,
 * the byte order mark U+FEFF, the soft hyphen U+00AD, the direction marks) are dropped; every whitespace run (a no-break space and a tab too) becomes ONE
 * plain space; the ends are trimmed. Case, accents and the Unicode form are left to the pairer (each folds them its own way). A zero-width space that
 * stood BETWEEN two words with no space beside it glues them (`Reef<ZWSP>Salt` -> `ReefSalt`): the character carries no word break of its own, and
 * the measured names use it only next to a hyphen. The search box's term is cleaned the same way (`apps/api/src/common/search-words.ts`).
 */
export function cleanNameText(text: string): string {
  return text
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}
