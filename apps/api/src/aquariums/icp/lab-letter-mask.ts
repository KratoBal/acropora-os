/**
 * NO NAME GOES TO THE MODEL (card d9f9761f; acrobot 80655). The letter is prose, so what is taken out is what is KNOWN: the names of
 * the report's head and of the OS's records, and what has the shape of an address or a phone number. Names are compared without
 * accents and case (a foreign laboratory writes "Évő" as "Evo"). A personal detail that matches none of these is not recognised, which
 * is why the approver is shown exactly what the model was given.
 */
export interface LetterNames {
  /** a person or customer: the whole text and EVERY word of it */
  people: readonly (string | null | undefined)[];
  /** an aquarium or tank: the whole text, and only its words that are not ordinary ones */
  places: readonly (string | null | undefined)[];
}

/** Letters that carry their mark in themselves: taking the combining marks off does not reach them. */
const PLAIN_LETTER: Readonly<Record<string, string>> = {
  ø: "o",
  ł: "l",
  đ: "d",
  ß: "ss",
  æ: "ae",
  œ: "oe",
};

const folded = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[øłđßæœ]/g, (letter) => PLAIN_LETTER[letter]!);

/** Ordinary words of a tank's name: masked, they would take the letter's meaning with them. */
const ORDINARY = new Set(
  [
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
  ].map(folded),
);
const MIN_PLACE_WORD = 4;

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordsOf = (value: string) =>
  value.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** A German name also as it is written without its umlauts: "Müller" may arrive as "Mueller". */
const spellings = (name: string) => [
  folded(name),
  folded(
    name.normalize("NFC").replace(/[äöü]/giu, (umlaut) => `${folded(umlaut)}e`),
  ),
];

/** What is searched for, folded; the longest first, so a full name is one mark and not one per word. */
function termsOf({ people, places }: LetterNames): string[] {
  const terms: string[] = [];
  for (const person of people) {
    if (!person?.trim()) continue;
    // one letter is an initial, not a name: masked, it would hit every "a"
    const words = wordsOf(person.normalize("NFC")).filter((w) => w.length > 1);
    terms.push(person.trim(), ...words);
  }
  for (const place of places) {
    if (!place?.trim()) continue;
    const words = wordsOf(place.normalize("NFC"));
    // a name made of ordinary words only is left alone, as a whole too
    if (words.every((w) => ORDINARY.has(folded(w)))) continue;
    terms.push(
      place.trim(),
      ...words.filter(
        (w) => w.length >= MIN_PLACE_WORD && !ORDINARY.has(folded(w)),
      ),
    );
  }
  return [
    ...new Set(terms.flatMap(spellings).filter((t) => t.length > 1)),
  ].sort((a, b) => b.length - a.length);
}

/** Each term found in the folded text is replaced in the text as written. */
function maskTerms(text: string, terms: readonly string[]): string {
  // the folded text, and for each of its places the character of the original it came from
  let plain = "";
  const from: number[] = [];
  const chars = [...text];
  chars.forEach((char, index) => {
    for (const unit of folded(char)) {
      plain += unit;
      for (let i = 0; i < unit.length; i++) from.push(index);
    }
  });
  const taken: { start: number; end: number }[] = [];
  for (const term of terms) {
    const found = new RegExp(
      `(?<![\\p{L}\\p{N}])${escaped(term)}(?![\\p{L}\\p{N}])`,
      "gu",
    );
    for (const match of plain.matchAll(found)) {
      const start = from[match.index]!;
      let end = from[match.index + match[0].length - 1]! + 1;
      // a mark written on its own belongs to the letter before it
      while (end < chars.length && folded(chars[end]!) === "") end++;
      if (!taken.some((t) => start < t.end && end > t.start))
        taken.push({ start, end });
    }
  }
  for (const { start, end } of taken.sort((a, b) => b.start - a.start))
    chars.splice(start, end - start, "[név]");
  return chars.join("");
}

/** Only a number that says it is a phone's: a measured value or a date is not one. */
const PHONE =
  /(?<![\d.,])(?:(?:\+[1-9]|00[ .]?[1-9])[\d ()./-]{6,}\d|06[ /-]?[1-9][\d ()./-]{6,}\d|06\.(?:20|30|31|50|70)\.[\d .-]{5,}\d)/g;

export function maskLetter(text: string, names: LetterNames): string {
  const out = text
    .normalize("NFC")
    .replace(
      /[\p{L}\p{N}_.+-]+@[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+/gu,
      "[e-mail]",
    )
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[link]")
    .replace(PHONE, "[telefonszám]");
  return maskTerms(out, termsOf(names));
}
