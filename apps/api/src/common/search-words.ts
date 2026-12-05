/**
 * A SEARCH BOX'S TERM, WORD BY WORD (card 2c24953c, t-20261205-szavankenti-kereses).
 *
 * 84 product names carry a double space and 4 a zero-width space (polip's measurement, 2026-09-04). A `contains` on the whole
 * term misses such a name whenever the user types the words with one plain space. So the term is split into words, and every
 * word must be found, each in any of the searched fields.
 *
 * The term is cleaned, the stored side is not (a Prisma `contains` cannot normalize a column):
 * - invisible format characters (Unicode Cf: the zero-width space, U+FEFF, U+2060 ...) are dropped from the term;
 * - any whitespace run, a no-break space too, separates two words.
 * A stored name with a zero-width space BETWEEN two words is still found by those two words, each looked for on its own; only the
 * two words typed glued together miss it.
 */

/** Words past this are ignored: a longer term only narrows less, it never fails. */
export const SEARCH_WORD_LIMIT = 8;

export function searchWords(term: string | null | undefined): string[] {
  if (!term) return [];
  const words = term
    .replace(/\p{Cf}/gu, "")
    .split(/\s+/u)
    .filter(Boolean);
  return [...new Set(words)].slice(0, SEARCH_WORD_LIMIT);
}

/** Every word in at least one of the fields: one `AND` member per word, an `OR` over the fields inside. No words, no member. */
export function everyWordIn<Where>(
  words: readonly string[],
  fields: (word: string) => Where[],
): { OR: Where[] }[] {
  return words.map((word) => ({ OR: fields(word) }));
}
