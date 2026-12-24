/**
 * NO NAME GOES TO THE MODEL (card d9f9761f; acrobot 80655). The letter is prose, so what is taken out is what is KNOWN: the names of
 * the report's head and of the OS's records, and what has the shape of an address or a phone number. A personal detail that matches
 * none of these is not recognised, which is why the approver is shown exactly what the model was given.
 */
export interface LetterNames {
  /** a person or customer: the whole text and EVERY word of it */
  people: readonly (string | null | undefined)[];
  /** an aquarium or tank: the whole text, and only its words that are not ordinary ones */
  places: readonly (string | null | undefined)[];
}

/** Ordinary words of a tank's name: masked, they would take the letter's meaning with them. */
const ORDINARY = new Set([
  "akvárium",
  "aquarium",
  "coral",
  "display",
  "fish",
  "main",
  "marine",
  "medence",
  "nano",
  "reef",
  "salt",
  "system",
  "tank",
  "tengeri",
  "water",
  "zátony",
]);
const MIN_PLACE_WORD = 4;

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordsOf = (value: string) =>
  value.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function termsOf({ people, places }: LetterNames): string[] {
  const terms: string[] = [];
  for (const person of people) {
    if (!person?.trim()) continue;
    // one letter is an initial, not a name: masked, it would hit every "a"
    terms.push(person.trim(), ...wordsOf(person).filter((w) => w.length > 1));
  }
  for (const place of places) {
    if (!place?.trim()) continue;
    const words = wordsOf(place);
    // a name made of ordinary words only is left alone, as a whole too
    if (words.every((w) => ORDINARY.has(w.toLowerCase()))) continue;
    terms.push(
      place.trim(),
      ...words.filter(
        (w) => w.length >= MIN_PLACE_WORD && !ORDINARY.has(w.toLowerCase()),
      ),
    );
  }
  // the longest first, so a full name is one mark and not one per word
  return [...new Set(terms.filter((t) => t.length > 1))].sort(
    (a, b) => b.length - a.length,
  );
}

export function maskLetter(text: string, names: LetterNames): string {
  let out = text
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[e-mail]")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[link]")
    // only a number that says it is a phone's: a measured value or a date is not one
    .replace(/(?:\+|\b00|\b06[ /-]?)\d[\d ()/-]{6,}\d/g, "[telefonszám]");
  for (const term of termsOf(names))
    out = out.replace(
      new RegExp(
        `(?<![\\p{L}\\p{N}])${escaped(term)}(?![\\p{L}\\p{N}])`,
        "giu",
      ),
      "[név]",
    );
  return out;
}
