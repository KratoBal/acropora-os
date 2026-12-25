/**
 * THE WORDS OF THE QUESTION, AS THE SEARCH ASKS FOR THEM (cards 9a183cf4, 6455ae85).
 *
 * The AI service sends the customer's whole message on purpose, so turning it into search words is done here:
 *
 * 0. a question about the shop's services alone (`asksOnlyAboutServices`), or with nothing but words that ask (`onlyAsks`), is not
 *    searched for at all;
 * 1. when it holds words that ask ("mennyibe kerül", "adagolása") or a size ("22 kg"), the words that ask are left out FIRST, and the rest is split the way the index
 *    splits it (`piecesFirst`). With every word required, "Mennyi a ... adagolása?" missed 1150 of the shop's 1497 products by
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
  "mennyibe mennyi mennyiért kerül kerülnek kerülne ár ára árak áraik árát árban drága olcsó forint forintba ft pénz pénzbe",
  "van vane vannak volna lenne raktáron raktár készlet készleten készletetek kapható kaphatók kapni elérhető",
  "rendelhető rendelni megrendelhető árultok árulnak árusítotok tartotok forgalmaztok adjátok adtok",
  "nálatok nálunk önöknél tőletek boltban üzletben webshopban",
  "szia sziasztok hello helló jó napot üdv üdvözlöm köszi köszönöm kérem kérek",
  "szeretnék szeretném venni vásárolni vennék keresek keresem kellene kéne kell nekem",
  "tudtok tudnátok tudna ajánlani ajánlotok mondani adni érdekelne érdekel érdeklődöm érdeklődnék",
  // of its dosing and use. "Adag" alone is not here: products have it in their names ("2 havi adag")
  "adagolás adagolása adagolását adagolásáról adagolni adagoljam adagoljuk adagoljak adagolható adagja adagját",
  "használat használata használatát használni használjam használjuk használjak használható hogyan mire jó",
  "adjak adjam adjunk elég mekkora erős tegyek tegyem tegyünk mennyit gyakran hányszor naponta hetente napi heti bele hozzá terméket termékből termékről termék",
  // of a recommendation; none of these stands in a product's name
  "tudsz tudnál vegyek vegyem veszek válassz válasszak mutass mutasd mutatni mutatnál keress mondj segíts segítesz légy szíves légyszi",
  "legjobb jobb legolcsóbb olcsóbb megfelelő ideális hasonló másik másikat más mást valami valamit valamilyen bármi kezdőknek",
  "hogy és vagy is a az egy ez ezt azt még most azonnal való milyen melyik mi mit hány darab db belőle ebből",
);

/** "Ajánlj egy másik aminosav tápot korallokhoz" found nothing, the 46 products with an amino acid needed the word "ajánlj" too (murena, 2026-12-24). By its beginning, for the endings. */
const RECOMMEND_WORD = /^(?:ajanl|javas[ol])/;

/**
 * "200 literes akváriumhoz": the tank the product is for, not a size of the product. Only with an ending that says for or into, so "Juwel 200 literes akvárium" keeps its size,
 * and a thousand has one number before it: the "32" of "Hydra 32 200 literes akváriumhoz" is the lamp's (barracuda on #3710).
 */
const FOR_A_TANK =
  /(?<![\p{L}\p{N}.,])(?:\d[ .]\d{3}|\d+)(?:[.,]\d+)?\s*(?:l|liter|literes)(?:-?es)?\s+(?:tengeri\s+|korallos\s+)?(?:akv[áa]rium|medenc[ée]|rendszer)(?:[aeo]?m|[ue]?nk)?(?:hoz|hez|ba|be|ra|re|ban|ben|nak|nek)(?!\p{L})/giu;

/**
 * HOW MUCH OF IT, AND FOR HOW MUCH WATER. "Hány kiló Reef Salt kell?" required the word "kiló" and found nothing, "Mennyi AMIN-t adjak 200 literre?" gave a bottle of 200 ml and two
 * fish: 21 and 52 of the shop's 1982 products were found by their own full names (2026-12-24). None of it is the product's:
 * - the unit that is asked for, right after "hány" or "mennyi";
 * - the words that ask for an amount ("öntsek", "van szükség"), and the water it goes into and the value to reach, ONLY in a question for an amount: "lehabzó 200 literhez"
 *   recommends, and its litres find the skimmers made for them.
 */
const SPOON = "(?:te[áa]s|ev[őo]|m[ée]r[őo])?kan[áa]l";
const PACK = "zs[áa]k|v[öo]d[öo]r|doboz|tasak|zacsk[óo]|flakon";
const ASKED_UNIT = new RegExp(
  `(?<!\\p{L})(h[áa]ny|mennyi)\\s+(?:kil[óo]\\p{L}*|kg|deka\\p{L}*|dkg|gramm\\p{L}*|gr?|mg|(?:milli)?liter\\p{L}*|m?l|csepp(?:et|nyi)?|${SPOON}\\p{L}*|kupak\\p{L}*|watt\\p{L}*)(?:-\\p{L}+)?(?![\\p{L}\\p{N}/])(?:\\s+(?:akv[áa]rium|medenc[ée])(?:hoz|hez|ba|be|ra|re))?(?!\\p{L})`,
  "giu",
);
/** "Hány zsák Reef Salt": the pack is a unit only right before what it holds. In "Hány zsák kell a szűrőbe?" it is the product. */
const ASKED_PACK = new RegExp(
  `(?<!\\p{L})(h[áa]ny)\\s+(?:${PACK})(?=\\s+([\\p{L}\\p{N}]+))`,
  "giu",
);
const NEEDED =
  "kell|megy|menjen|sz[üu]ks[ée]g(?:es|em|[üu]nk)?|tegy(?:ek|[üu]nk)|[öo]nts(?:ek|[üu]nk)|rakj(?:ak|unk)|vegy(?:ek|[üu]nk)|csepegtess(?:ek|[üu]nk)|haszn[áa]lj(?:ak|unk)|oldj(?:ak|unk)|keverj(?:ek|[üu]nk)|rendelj(?:ek|[üu]nk)|el[ée]g";
/** "Hány" and "mennyi" alone ask the price too ("Mennyi egy lehabzó 200 literhez?"): only with a unit after them, or with something needed or given later (barracuda on #3713). */
const ASKS_AN_AMOUNT = new RegExp(
  `(?<!\\p{L})(?:mennyit|adagol\\p{L}*|adagj?a|(?:napi|heti)\\s+adag|adj(?:ak|am|unk|on)|(?:h[áa]ny|mennyi)(?:\\s+(?:kil[óo]|kg|deka|dkg|gramm|gr?|mg|(?:milli)?liter|m?l|csepp|${SPOON}|kupak)|(?=\\s)[^]*(?<!\\p{L})(?:${NEEDED})))(?!\\p{L})`,
  "iu",
);
/** "Az AMIN-ból mennyi a napi adag 200 literre?" gave one product, whose text says "adag". Only beside the time: products have the word in their names ("2 havi adag"). */
const DOSE_A_DAY =
  /(?<!\p{L})(?:napi|heti)\s+adag(?:ot|ja|j[áa]t|om|omat)?(?!\p{L})/giu;
/**
 * THE CUSTOMER'S OWN TANK, TOLD FIRST: "200 literes akváriumom van, mennyi AMIN-t adjak?" required "200" and "akváriumom", and 14 of the shop's 1982 products were found by their own full
 * names (2026-12-25). It names no product. For a device it is the litres it has to be made for, so there it reads as "200 literhez" (`sizedDevice`).
 */
const MY_TANK =
  "(?:(?:akv[áa]rium|medenc[ée]|rendszer)(?:[aeo]?m|[uüe]?nk)(?:ban|ben)?|v[ií]z(?:em|[üu]nk))(?!\\p{L})(?:\\s+(?:van|m[ée]rete|t[ée]rfogata)(?!\\p{L}))?";
/** "Kétszáz", "százhúsz", "ezerkétszáz": tens and above, for "hat" and "fél" are other words too. */
const COUNTED =
  "(?:(?:(?:k[ée]t|h[áa]rom|n[ée]gy|[öo]t)?ezer)?(?:(?:k[ée]t|h[áa]rom|n[ée]gy|[öo]t|hat|h[ée]t|nyolc|kilenc)?sz[áa]z)?(?:t[íi]z|h[úu]sz|harminc|negyven|[öo]tven|hatvan|hetven|nyolcvan|kilencven)|(?:(?:k[ée]t|h[áa]rom|n[ée]gy|[öo]t)?ezer)?(?:k[ée]t|h[áa]rom|n[ée]gy|[öo]t|hat|h[ée]t|nyolc|kilenc)?sz[áa]z|(?:k[ée]t|h[áa]rom|n[ée]gy|[öo]t)?ezer)";
const HOW_MANY = `(?<![\\p{L}\\p{N}.,])((?:\\d[ .]\\d{3}|\\d+)(?:[.,]\\d+)?|${COUNTED})\\s*(?:l|liter|literes)(?:-?es)?(?!\\p{L})(?:\\s+v[ií]z(?:\\s+van)?(?!\\p{L}))?`;
const OWN_TANK = new RegExp(
  `${HOW_MANY}\\s+(?:(?:az?|tengeri|korallos)\\s+)?${MY_TANK}|(?<!\\p{L})${MY_TANK}\\s+(?:(?:kb\\.?|k[öo]r[üu]lbel[üu]l|nett[óo]|brutt[óo])\\s+)?${HOW_MANY}`,
  "giu",
);
/** "Mit adjak a halaknak 200 literbe?": which one, not how much of it. A price beside the amount is no such question ("Mennyi Reef Salt kell 200 literhez és mennyi az ára?"). */
const ASKS_WHICH =
  /(?<!\p{L})(?:milyen|melyik|aj[áa]nl|javas[ol]|mit(?!\p{L})|h[áa]ny\s+(?:l\/h|literes)\s+(?!akv[áa]rium|medenc|v[íi]z)\p{L})/iu;
/** "Adj AMIN-t!" and "adj egy lehabzót" ask; "Newa Wave ADJ" is a pump, in small letters too. */
const GIVE_ME =
  /(?<!\p{L})(?:Adj(?=\s)|[Aa]dj(?=\s+(?:egy|m[ée]g|m[áa]r|nek(?:em|[üu]nk)|valami\p{L}*|k[ée]rlek)(?!\p{L})))/gu;
/**
 * A DEVICE AND THE LITRES OF ITS WATER. "Hány lehabzó kell 200 literhez?" gave all 77, upgrade kits first, for the ones made for so many (barracuda on #3713), and "Mekkora fűtő kell
 * 200 literhez?" gave fish, because their texts say "fűtő" and "200" too. So the litres count only for what is a device by its NAME (`sizedDevice`); when none is made for so many,
 * they are dropped and every device of the kind is found (2026-12-25). Only for the four kinds whose texts say the size of the tank: a pump's litres are what it moves in an hour
 * ("300 literhez" gave one of 300 l/h), and a filter's are of its bottle. What is for a filter ("szűrőanyag") is no device: the ending ends the word.
 */
const SIZED = "lehabz[óo]|h[űu]t[őo]|f[űu]t[őo]|[áa]ramoltat[óo]";
const OTHER =
  "l[áa]mp[áa]|vil[áa]g[íi]t[áa]s|sz[űu]r[őo]|pump[áa]|szivatty[úu]|f[űu]t[ée]s|ster(?:il|el)iz[áa]l[óo]";
const ENDING =
  "(?:[aeoöáé]?t|k|[ao]k|[aeoöáé]?kat|[aeoöáé]?ket|n[ae]k|h[oeö]z)?(?!\\p{L})";
const SIZED_DEVICE = new RegExp(`(?:${SIZED})${ENDING}`, "iu");
const DEVICE = new RegExp(`(?:${SIZED}|${OTHER})${ENDING}`, "iu");
const LITRES =
  /(?<![\p{L}\p{N}.,])(?:\d[ .]\d{3}|\d+)(?:[.,]\d+)?\s*(?:l|liter)-?(?:hoz|hez|ba|be|ra|re|ban|ben|nak|nek)(?!\p{L})/giu;
const WATER = "(?:(?:tenger|csere|ozm[óo]zis)?v[íi]z|v[íi]zcser[ée])";
const INTO = "(?:hoz|hez|ba|be|ra|re|ban|ben|nak|nek)";
const FOR_THE_WATER = new RegExp(
  `(?<![\\p{L}\\p{N}.,])(?:(?:\\d[ .]\\d{3}|\\d+)(?:[.,]\\d+)?\\s*)?(?:(?:l|liter)-?${INTO}|literenk[ée]nt|(?:l|liter|literes)(?:-?es)?\\s+(?:(?:tengeri|s[óo]s|tiszta|friss)\\s+)?${WATER}${INTO})(?!\\p{L})` +
    `|(?<![\\p{L}\\p{N}.,])\\d+(?:[.,]\\d+)?\\s*(?:m?g\\/l(?:iter)?|ppt|ezrel[ée]k)(?:-?\\p{L}+)?(?!\\p{L})` +
    `|(?<!\\p{L})(?:${WATER}${INTO}|c[ée]l(?:[ée]rt[ée]k\\p{L}*|om|hoz)?)(?!\\p{L})`,
  "giu",
);
const AMOUNT_WORDS = new RegExp(
  `(?<!\\p{L})(?:tenni|ha|old(?:jak|jam|junk)(?:\\s+fel)?|keverj(?:ek|em|[üu]nk)(?:\\s+(?:be|ki|el))?|${NEEDED})(?!\\p{L})`,
  "giu",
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
  /** Its parts by their beginnings, all of them required; for a size, the ways it is written. */
  beginnings: string;
}

/** A Hungarian ending typed after a hyphen, in small letters: "AMIN-t", "250ml-es", "500 ml-esből", "Radion-hoz". The "S" of "Bio-S" is a name. */
const TYPED_ENDING =
  /(?<=[\p{L}\p{N})"])-(?:[aeoöáé]?t|[aeoö]?s(?:[aeoö]?t|[br][oóöő]l|h[oeö]z|n[ae]k|n[aeáé]l|r[ae]|b[ae]n?)?|[aeoö]?k|b[ae]n?|[brt][oóöő]l|h[oeö]z|n[ae]k|n[aeáé]l|v[ae]l|r[ae]|ért|ig)(?=[^\p{L}\p{N}]*$)/u;

/**
 * THE SAME ENDINGS TYPED WITHOUT A HYPHEN: "Reef Saltból", "Lehabzóból". The index takes the accents off before it cuts the endings, so it knows no "-ból", "-ről", "-tól": of the 1090
 * foreign words in the names 3 were found with "-ból", 1045 with this; and "Salt" is "sal" there, "Saltot" is "salt" (2026-12-24). The word without the ending is asked for BESIDE the typed one, whole.
 * Three words of the names only look inflected; "Van Amtra?" gave AMIN first (barracuda on #3714).
 */
const BARE_ENDING =
  /^(?!(?:amtra|agent|kim[ée]rt)$)(?:(\p{L}{2,}?)(?:[brt][oóő]l|n[aáé]l|[eé]rt)|(\p{L}{3,}?)(?:[aeoöáé]?t|n[ae]k|h[oeö]z|b[ae]n?|r[ae]))$/iu;

/**
 * THE SIZE, HOWEVER IT IS WRITTEN. The index holds "22kg" as one word and "22 kg" as two, and 861 of the shop's 1981 names write it together: asked with a space, 425 of
 * them were not found ("Aquaforest Reef Salt 22 kg"), and "Reef Salt 2 kg" gave two aquarium sets that say "20" and "kg" somewhere (2026-12-24). So a number and its unit
 * are one piece, side by side in the text, and the number is that number. Each row: the same unit in the ways it is written, without accents.
 */
const UNITS: ReadonlyArray<readonly string[]> = [
  ["kg", "kilo", "kilos", "kilogramm", "kilogrammos"],
  ["g", "gr", "gramm", "grammos"],
  ["ml", "milliliter", "milliliteres"],
  ["l", "liter", "literes"],
  ["mm", "millimeter", "millimeteres"],
  ["cm", "centi", "centis", "centimeter", "centimeteres"],
  ["m", "meter", "meteres"],
  ["w", "watt", "wattos"],
];
/** "l/h", "liter/nap": the same units, by the time. */
const PER = /^(\p{L}+)\/(h|ora|nap|perc|min)$/u;
const NUMBER = /^[^\p{L}\p{N}-]*-?(\d+)(?:[.,](\d+))?$/u;
const NUMBER_AND_UNIT =
  /^[^\p{L}\p{N}-]*-?(\d+)(?:[.,](\d+))?(\p{L}+(?:\/\p{L}+)?)$/u;

function unitsOf(word: string): string[] | undefined {
  const written = plain(word.replace(/[^\p{L}\p{N}]+$/u, ""));
  const [, unit, per] = PER.exec(written) ?? [];
  const ways = UNITS.find((row) => row.includes(unit ?? written));
  return ways?.map((way) => (per ? `${way}/${per}` : way));
}

/** One amount in one unit, as the index splits it: "7,5kg" is "7" and "5kg" there, "11.500" one number, "-1000ml" a minus number, "/100g" and "350l/h" one path each, and
 * "3 ml-es" has "ml-es" between the number and the unit. */
function writtenAs(
  whole: string,
  fraction: string | undefined,
  unit: string,
): string[] {
  const path = unit.includes("/");
  const lead = fraction === undefined ? "" : `${whole} <-> `;
  const number = `${lead}${fraction ?? whole}`;
  // a path keeps the ending that was typed after it: "l/h-s"
  const apart = path ? `'${unit}':*` : unit;
  return [
    path ? `${lead}'${fraction ?? whole}${unit}':*` : `${number}${unit}`,
    `${number} <-> ${apart}`,
    `${number} <2> ${apart}`,
    ...(path
      ? [
          `${number} <-> ${unit.replace("/", " <-> ")}`,
          `${number}${unit.replace("/", " <-> ")}`,
        ]
      : []),
    ...(fraction === undefined
      ? [
          `'-${whole}' <-> ${apart}`,
          `'/${whole}' <-> ${apart}`,
          `'/${whole}${unit}':*`,
        ]
      : [`'${whole}.${fraction}' <-> ${apart}`]),
  ];
}

/** A litre is a thousand millilitres to the customer, and so is a kilogram a thousand grams: "AMIN 1 liter" is the "AMIN 1000ml". */
const THOUSANDS: ReadonlyArray<readonly [big: string, small: string]> = [
  ["l", "ml"],
  ["kg", "g"],
];

function sizePiece(
  whole: string,
  fraction: string | undefined,
  units: readonly string[],
): QuestionPiece {
  const ways = units.flatMap((unit) => writtenAs(whole, fraction, unit));
  const value = Number(`${whole}.${fraction ?? 0}`);
  for (const [big, small] of THOUSANDS) {
    const [other, amount] = units.includes(big)
      ? [small, value * 1000]
      : units.includes(small)
        ? [big, value / 1000]
        : [undefined, 0];
    const same = /^(\d+)(?:\.(\d{1,3}))?$/.exec(String(amount));
    if (other && same && amount > 0)
      ways.push(
        ...unitsOf(other)!.flatMap((unit) =>
          writtenAs(same[1]!, same[2], unit),
        ),
      );
  }
  return { texts: [], beginnings: ways.map((way) => `(${way})`).join(" | ") };
}

/** A number in words is left out for a device too: no text of a product has "kétszáz". */
const readOwnTank = (query: string) =>
  query.replace(OWN_TANK, (_, before?: string, after?: string) => {
    const litres = before ?? after ?? "";
    return DEVICE.test(query) && /^\d/u.test(litres)
      ? `${litres} literhez`
      : " ";
  });

interface Question {
  /** Words that ask stood in it, and were left out. */
  asks: boolean;
  /** It holds a size. */
  sized: boolean;
  pieces: QuestionPiece[];
  /** It names a service of the shop. */
  service: boolean;
  /** It holds a word that may name a product. */
  product: boolean;
}

/**
 * "first" keeps the sizes and drops the water; "last" takes a number and its unit apart; "sizedDevice" wants the device in the name, and has no litres either: they are a piece of their own.
 */
type Step = "sizedDevice" | "first" | "last";

function readQuestion(query: string, step: Step = "first"): Question {
  const sizes = step !== "last";
  let asked = false;
  let service = false;
  let product = false;
  let count = false;
  let sized = false;
  // a control character ends a word (Postgres refuses a NUL), and so does a mark typed without a space: "Szia,Tunze"
  const withoutUnit = readOwnTank(query)
    .replace(ASKED_UNIT, "$1")
    .replace(ASKED_PACK, (whole, many: string, next: string) =>
      ASKING_WORDS.has(plain(next)) || FILLER_WORDS.has(plain(next))
        ? whole
        : many,
    )
    .replace(GIVE_ME, " ")
    .replace(FOR_A_TANK, " ")
    .replace(DOSE_A_DAY, " ");
  const amount = ASKS_AN_AMOUNT.test(query);
  const withoutAmount = amount
    ? withoutUnit.replace(AMOUNT_WORDS, " ")
    : withoutUnit;
  const device = DEVICE.test(query);
  // the last step, the one without sizes, comes when nothing was found with the litres
  const keepsWater = sizes && !device && ASKS_WHICH.test(query);
  let withoutTank = withoutAmount;
  if (amount && !keepsWater)
    withoutTank = withoutAmount.replace(FOR_THE_WATER, " ");
  else if (device && !keepsWater)
    withoutTank = withoutAmount.replace(LITRES, " ");
  if (withoutTank !== query) asked = true;
  const words = withoutTank.split(/[\s\p{Cc}]+|(?<=\p{L})[,;:!?](?=\p{L})/u);
  const pieces = words.flatMap((whole, index) => {
    const word = whole.replace(TYPED_ENDING, "");
    // "22 kg": the unit goes with the number before it
    if (sizes && NUMBER.test(words[index - 1] ?? "") && unitsOf(word))
      return [];
    const alone = NUMBER.exec(word);
    const size =
      alone ?? NUMBER_AND_UNIT.exec(word.replace(/[^\p{L}\p{N}]+$/u, ""));
    const units = unitsOf(
      alone
        ? (words[index + 1] ?? "").replace(TYPED_ENDING, "")
        : (size?.[3] ?? ""),
    );
    if (sizes && size && units) {
      sized = true;
      return [sizePiece(size[1]!, size[2], units)];
    }
    const parts = word.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const asks = (part: string, at: number) =>
      ASKING_WORDS.has(plain(part)) ||
      RECOMMEND_WORD.test(plain(part)) ||
      (at > 0 && plain(part) === "e"); // "van-e"
    if (parts.every(asks)) {
      if (parts.length > 0) asked = true;
      return [];
    }
    for (const part of parts.map(plain)) {
      if (SERVICE_WORD.test(part)) service = true;
      else if (COUNT.test(part)) count = true;
      else if (!FILLER_WORDS.has(part)) product = true;
    }
    if (
      step === "sizedDevice" &&
      parts.length === 1 &&
      SIZED_DEVICE.test(parts[0]!)
    ) {
      // A is the weight of the name; "akváriumhűtő" is one word there
      const names = [parts[0]!, parts[0]!.replace(BARE_ENDING, "$1$2")];
      return [
        {
          texts: [],
          beginnings: [...new Set(names)]
            .flatMap((name) => [`${name}:*A`, `akvárium${name}:*A`])
            .join(" | "),
        },
      ];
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
            typed.replace(BARE_ENDING, "$1$2"),
            // "a koralltápotok": yours, the shop's
            ...(/^\p{L}{4,}(?:[oeö]t[oeö]k|[aeáé]tok|[eé]tek)$/iu.test(typed)
              ? [typed.replace(/(?:[oeö]t[oeö]k|t[oe]k)$/iu, "")]
              : []),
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
    sized,
    service,
    product: product || ((count || sized) && !service),
  };
}

/**
 * What is between two spaces, without the words that ask; empty when only the shop's services and filler words are left. The number and its unit apart here: the last step,
 * for a size the index holds in a way `sizePiece` does not know.
 */
export function questionPieces(query: string): QuestionPiece[] {
  const { pieces, product } = readQuestion(query, "last");
  return product ? pieces : [];
}

/**
 * A device with the litres of its water ("hűtő 300 literhez"): the ones by name that say so many, "300 literig" and "(200-600liter)" too, where the number stands apart from its unit.
 * That number, not one that begins like it: "50 literhez" is not "500 liter". Empty for any other question.
 */
export function sizedDevice(query: string): QuestionPiece[] {
  const [litres] = readOwnTank(query).match(LITRES) ?? [];
  if (!litres || !SIZED_DEVICE.test(query)) return [];
  const many = litres.replace(/[ .](?=\d{3})/gu, "").match(/^\d+/u)![0];
  const unit = "(liter:* | l)";
  return [
    ...readQuestion(query, "sizedDevice").pieces,
    {
      texts: [],
      beginnings: [
        `${many}l:*`,
        // in the name, "(200-600liter)" or "V4 300 literig", or right before the unit in the text
        `(${many}:A | '-${many}':A) & ${unit}`,
        `(${many} | '-${many}') <-> ${unit}`,
        `(${many} | '-${many}') <2> ${unit}`,
      ].join(" | "),
    },
  ];
}

/** The same, only when words that ask were left out or it holds a size: what is searched for first. Empty for any other bare name. */
export function piecesFirst(query: string): QuestionPiece[] {
  const { pieces, asks, sized, product } = readQuestion(query);
  return (asks || sized) && product ? pieces : [];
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
