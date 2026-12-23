/**
 * THE WORDS OF THE QUESTION, AS THE SEARCH ASKS FOR THEM (card 9a183cf4).
 *
 * The AI service sends the customer's whole message on purpose, so turning it into search words is done here, in two steps:
 *
 * 1. every word is required, as always (`everyWord`). Whatever this finds is the answer, unchanged;
 * 2. only when it finds nothing: the words that ask are left out, and the rest is split the way the index splits it
 *    (`questionPieces`). Every remaining word is still required: with one allowed to be missing, a question about the weather got
 *    products too.
 */

/** The letters and digits of each word, glued together: "Mag-Float" is `MagFloat`, which the index does not hold. Step 2 is for that. */
export function everyWord(query: string): string[] {
  return query
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]+/gu, ""))
    .filter((word) => word.length > 0);
}

/** Words that ask or greet, and never name a product. Compared without accents and in lower case. */
const ASKING_WORDS = wordSet(
  "mennyibe mennyi mennyiért kerül kerülnek kerülne ár ára árak áraik árát árban drága olcsó forint ft",
  "van vane vannak volna lenne raktáron raktár készlet készleten készletetek kapható kaphatók kapni elérhető",
  "rendelhető rendelni megrendelhető árultok árulnak árusítotok tartotok forgalmaztok adjátok adtok",
  "nálatok nálunk önöknél tőletek boltban üzletben webshopban",
  "szia sziasztok hello helló jó napot üdv üdvözlöm köszi köszönöm kérem kérek",
  "szeretnék szeretném venni vásárolni vennék keresek keresem kellene kéne kell nekem",
  "tudtok tudnátok tudna ajánlani ajánlotok mondani adni érdekelne érdekel érdeklődöm érdeklődnék",
  "hogy és vagy is a az egy ez ezt azt még most azonnal való milyen melyik mi mit hány darab db belőle ebből",
);

/**
 * The shop's services. Beside other words they stay required (dropping "rendelésem" from "Mikor érkezik meg a rendelésem?" would leave
 * a hit for "érkezik"); when nothing else is left, the question is not about a product, and the word would list every product whose
 * text mentions it.
 */
const SERVICE_WORDS = wordSet(
  "szállítás szállítási szállítást kiszállítás szállítjátok átvétel átvenni rendelés rendelésem rendelésemet garancia",
);

function wordSet(...lines: string[]): ReadonlySet<string> {
  return new Set(lines.join(" ").split(" ").map(plain));
}

function plain(word: string): string {
  return word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

export interface QuestionPiece {
  /** For the index's own parser: "7028.900" is one number there, "350l/h" and "/100g" are one path each. */
  texts: string[];
  /** Its parts by their beginnings, all of them required. */
  beginnings: string;
}

/** What is between two spaces, without the words that ask; empty when nothing else is left. */
export function questionPieces(query: string): QuestionPiece[] {
  let product = false;
  const pieces = query.split(/\s+/).flatMap((word) => {
    const parts = word.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const asks = (part: string, index: number) =>
      ASKING_WORDS.has(plain(part)) || (index > 0 && plain(part) === "e"); // "van-e"
    if (parts.every(asks)) return [];
    product ||= !parts.every((part) => SERVICE_WORDS.has(plain(part)));
    const typed = word.replace(/^[^\p{L}\p{N}/]+|[^\p{L}\p{N}]+$/gu, "");
    return [
      {
        texts: [...new Set([typed, typed.replace(/^\/+/, "")])],
        beginnings: parts.map((part) => `${part}:*`).join(" & "),
      },
    ];
  });
  return product ? pieces : [];
}
