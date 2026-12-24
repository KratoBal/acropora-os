/**
 * THE WORDS OF THE QUESTION, AS THE SEARCH ASKS FOR THEM (cards 9a183cf4, 6455ae85).
 *
 * The AI service sends the customer's whole message on purpose, so turning it into search words is done here:
 *
 * 0. a question about the shop's services alone (`asksOnlyAboutServices`), or with nothing but words that ask (`onlyAsks`), is not
 *    searched for at all;
 * 1. when it holds words that ask ("mennyibe kerül", "adagolása"), they are left out FIRST, and the rest is split the way the index
 *    splits it (`piecesBesideAsking`). With every word required, "Mennyi a ... adagolása?" missed 1150 of the shop's 1497 products by
 *    their own full names, and "Mennyibe kerül a Fauna Marin Trace 1 ..." gave the Trace 2 alone, whose text happens to say "kerül"
 *    (2026-12-24);
 * 2. every word is required (`everyWord`), for a product's bare name, and when the first finds nothing;
 * 3. a name without a word that asks, when that finds nothing: its pieces (`questionPieces`).
 *
 * Every remaining word is always required: with one allowed to be missing, a question about the weather got products too.
 */

/** The letters and digits of each word, glued together: "Mag-Float" is `MagFloat`, which the index does not hold. The pieces are for that. */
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
  // of its dosing and use. "Adag" alone is not here: products have it in their names ("2 havi adag")
  "adagolás adagolása adagolását adagolásáról adagolni adagoljam adagoljuk adagoljak adagolható adagja adagját",
  "használat használata használatát használni használjam használjuk használjak használható hogyan mire jó",
  "adjak adjam adjunk tegyek tegyem tegyünk mennyit gyakran naponta hetente bele hozzá terméket termékből termékről termék",
  "hogy és vagy is a az egy ez ezt azt még most azonnal való milyen melyik mi mit hány darab db belőle ebből",
);

/**
 * The shop's services. Beside other words they stay required (dropping "rendelésem" from "Mikor érkezik meg a rendelésem?" would leave
 * a hit for "érkezik"); when nothing else is left, the question is not about a product, and the word would list every product whose
 * text mentions it. By their beginnings, for the endings ("garanciát", "szállítástok"); without accents, in lower case. "Szállító-" is
 * a product (a transport box), only "szállítok, szállítotok" are not. "Csere" and "csomag" are missing on purpose: products have them.
 */
const SERVICE_WORD =
  /^(?:garanci|jotall|szavatoss|(?:ki|hazhoz)?szallit(?!o(?!k$|tok$))|atvetel|atve(?:nni|het)|(?:meg)?rendeles|fizet|utanvet|visszakuld|nyitvatart|elerhetoseg)/;

/**
 * Words that do not make a question one about a product either: the database's own filler words (Postgres `hungarian.stop`, which it
 * drops from the search AFTER this file is done), and the words of time. Without them "Mennyi lesz a szállítás?" would come down to
 * "szállítás" there (barracuda, #3667). They are not taken out here, only not counted.
 */
const FILLER_WORDS = wordSet(
  "a ahogy ahol aki akik akkor alatt által általában amely amelyek amelyekben amelyeket amelyet amelynek ami amit amolyan",
  "amíg amikor át abban ahhoz annak arra arról az azok azon azt azzal azért aztán azután azonban bár be belül benne cikk",
  "cikkek cikkeket csak de e eddig egész egy egyes egyetlen egyéb egyik egyre ekkor el elég ellen elő először előtt első",
  "én éppen ebben ehhez emilyen ennek erre ez ezt ezek ezen ezzel ezért és fel felé hanem hiszen hogy hogyan igen így",
  "illetve ill. ill ilyen ilyenkor ison ismét itt jó jól jobban kell kellett keresztül keressünk ki kívül között közül",
  "legalább lehet lehetett legyen lenne lenni lesz lett maga magát majd már más másik meg még mellett mert mely melyek mi",
  "mit míg miért milyen mikor minden mindent mindenki mindig mint mintha mivel most nagy nagyobb nagyon ne néha nekem",
  "neki nem néhány nélkül nincs olyan ott össze ő ők őket pedig persze rá s saját sem semmi sok sokat sokkal számára",
  "szemben szerint szinte talán tehát teljes tovább továbbá több úgy ugyanis új újabb újra után utána utolsó vagy vagyis",
  "valaki valami valamint való vagyok van vannak volt voltam voltak voltunk vissza vele viszont volna",
  "nap napok napon belül hét héten hónap hónapig év évig óra órán idő ideig meddig",
  "tudok tudom tudnék tudnám lehetne lehetséges",
  "személyes személyesen költség költsége költséget díj díja díjat ingyenes ingyenesen ingyen házhoz",
);

/** "2 év garancia", "14 nap szállítás": beside a service word a number this short counts something. Longer ones are type numbers. */
const COUNT = /^\d{1,2}$/;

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

/** A Hungarian ending typed after a hyphen, in small letters: "AMIN-t", "250ml-es", "Radion-hoz". The "S" of "Bio-S" is a name. */
const TYPED_ENDING =
  /(?<=[\p{L}\p{N})"])-(?:[aeoöáé]?t|[aeoö]?s|[aeoö]?k|b[ae]n?|b[óő]l|r[óő]l|t[óő]l|h[oeö]z|n[ae]k|n[áé]l|v[ae]l|r[ae]|ért|ig)(?=[^\p{L}\p{N}]*$)/u;

interface Question {
  /** Words that ask stood in it, and were left out. */
  asks: boolean;
  pieces: QuestionPiece[];
  /** It names a service of the shop. */
  service: boolean;
  /** It holds a word that may name a product. */
  product: boolean;
}

function readQuestion(query: string): Question {
  let asked = false;
  let service = false;
  let product = false;
  let count = false;
  // a control character ends a word (Postgres refuses a NUL), and so does a mark typed without a space: "Szia,Tunze"
  const words = query.split(/[\s\p{Cc}]+|(?<=\p{L})[,;:!?](?=\p{L})/u);
  const pieces = words.flatMap((whole) => {
    const word = whole.replace(TYPED_ENDING, "");
    const parts = word.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const asks = (part: string, index: number) =>
      ASKING_WORDS.has(plain(part)) || (index > 0 && plain(part) === "e"); // "van-e"
    if (parts.every(asks)) {
      if (parts.length > 0) asked = true;
      return [];
    }
    for (const part of parts.map(plain)) {
      if (SERVICE_WORD.test(part)) service = true;
      else if (COUNT.test(part)) count = true;
      else if (!FILLER_WORDS.has(part)) product = true;
    }
    const bare = (text: string) =>
      text.replace(/^[^\p{L}\p{N}/]+|[^\p{L}\p{N}]+$/gu, "");
    const typed = bare(word);
    return [
      {
        texts: [
          ...new Set([
            typed,
            typed.replace(/^\/+/, ""),
            // "Hydra 32/64-hez" is a name, and one path in the index with its ending
            bare(whole),
            // "ReefClear -1000ml" is a minus number there
            ...(/^\d/.test(typed) ? [`-${typed}`] : []),
          ]),
        ],
        beginnings: parts.map((part) => `${part}:*`).join(" & "),
      },
    ];
  });
  return {
    pieces,
    asks: asked,
    service,
    product: product || (count && !service),
  };
}

/** What is between two spaces, without the words that ask; empty when only the shop's services and filler words are left. */
export function questionPieces(query: string): QuestionPiece[] {
  const { pieces, product } = readQuestion(query);
  return product ? pieces : [];
}

/** The same, only when words that ask were left out: what is searched for first. Empty for a product's bare name. */
export function piecesBesideAsking(query: string): QuestionPiece[] {
  const { pieces, asks, product } = readQuestion(query);
  return asks && product ? pieces : [];
}

/**
 * "Mennyi az ára?": every word asks. It names nothing to look for, and requiring the words themselves gave 99 products of the shop,
 * the ones whose text happens to hold them ("Mire jó?" 255, 2026-12-24).
 */
export function onlyAsks(query: string): boolean {
  const { pieces, asks } = readQuestion(query);
  return asks && pieces.length === 0;
}

/**
 * "Van személyes átvétel?": a service and no product. It has nothing to look for, and requiring every word would still find something: the
 * index drops "van", and 158 products have the other two words in their text (the test shop's catalogue, 2026-12-24).
 */
export function asksOnlyAboutServices(query: string): boolean {
  const { service, product } = readQuestion(query);
  return service && !product;
}
