/**
 * A HELYI TERMÉK KÉSZLETKEZELÉSÉNEK ÉS MÉRTÉKEGYSÉGÉNEK ÁTÍRÁSA, AMIKOR MÁR VAN KÉSZLET VAGY MOZGÁS (acrobot 71040, kártya 94f8e5d0). TISZTA SZABÁLY: a tárolóból jövő tényeket
 * kapja, és megmondja, szabad-e, és ha nem, miért. Az ok magyar mondat, a felület szó szerint kiírja.
 *
 * ALAPELV (acrobot): ha az átkapcsolás nem egyértelmű, a kapcsoló TILT, és megmondja, miért. Az egyértelmű eset az, amelyik semmit nem rejt el és semmit nem hamisít:
 *  - KIKAPCSOLÁS (készletesről készlet nélkülire): csak ha nincs készlet vagy foglalás (különben a készlet eltűnne a listákról és a leltárból), és NEM volt készletmozgás (különben a készlet-történet
 *    egy készlet nélküli terméken maradna, amit a riportok már nem néznek). Aki nullázta, az a mozgás miatt ugyanúgy megáll: a történet a termék saját története.
 *  - BEKAPCSOLÁS (készlet nélkülire készletest): csak ha a terméket még nem adták el a pénztárban. Az eddigi eladások készletmozgás nélkül mentek, tehát a készlet nem tükrözné őket, és a
 *    készletkezelt helyi termék a pénztárban ma nem is adható el: az eddig működő eladás megszűnne.
 *  - A MÉRTÉKEGYSÉG átírása (acrobot 71080, barracuda #3457): csak ha nincs készlet vagy foglalás (a mennyiség a régi egységben van), NEM volt készletmozgás (a régi mozgás-sorok mennyisége a régi
 *    egységben áll, és a riportok az újjal olvasnák: 3 db-ból 3 liter lenne), és a terméket nem adták el a pénztárban (az eladás sorai is az egységgel értendők). Ugyanaz az elv, mint a kikapcsolásnál:
 *    a történet a termék saját története.
 *  - Csak az OS-ben felvett (origin LOCAL), Acropora-gazdájú termékre; a UNAS-terméket és az átvettet nem nyitjuk.
 */
export interface LocalProductFacts {
  origin: string | null;
  catalogAuthority: string | null;
  /** a készletsorok közül van olyan, amelyiken a készlet vagy a foglalás nem nulla */
  hasNonZeroStock: boolean;
  /** hány készletmozgás-sor tartozik a termék változataihoz */
  movementLines: number;
  /** hány pénztári eladás-sor tartozik a termék változataihoz */
  posSaleLines: number;
}

export type StockRuleCode =
  | "NOT_LOCAL"
  | "HAS_STOCK"
  | "HAS_MOVEMENTS"
  | "SOLD_WITHOUT_STOCK"
  | "HAS_SALES";

export type StockRuleVerdict =
  { allowed: true } | { allowed: false; code: StockRuleCode; message: string };

const ALLOWED: StockRuleVerdict = { allowed: true };

const deny = (code: StockRuleCode, message: string): StockRuleVerdict => ({
  allowed: false,
  code,
  message,
});

const isLocal = (facts: LocalProductFacts) =>
  facts.origin === "LOCAL" && facts.catalogAuthority === "ACROPORA";

const NOT_LOCAL = deny(
  "NOT_LOCAL",
  "Csak az OS-ben felvett termék készletkezelése és mértékegysége írható át; a UNAS-termék és az átvett termék nem.",
);

export function stockTrackingVerdict(
  facts: LocalProductFacts,
  current: boolean,
  next: boolean,
): StockRuleVerdict {
  if (!isLocal(facts)) return NOT_LOCAL;
  if (next === current) return ALLOWED;
  if (!next) {
    if (facts.hasNonZeroStock)
      return deny(
        "HAS_STOCK",
        "A terméknek van készlete vagy foglalása: kikapcsolva eltűnne a leltárból és a készletlistákról. Előbb nullázd le leltárral.",
      );
    if (facts.movementLines > 0)
      return deny(
        "HAS_MOVEMENTS",
        "A terméknek volt készletmozgása: a készletkezelés kikapcsolása után a története egy készlet nélküli terméken maradna. Ezt a kapcsolót ma nem lehet visszacsinálni.",
      );
    return ALLOWED;
  }
  if (facts.posSaleLines > 0)
    return deny(
      "SOLD_WITHOUT_STOCK",
      "A terméket már eladták a pénztárban készlet nélkül: az eladásokhoz nincs készletmozgás, és a készletkezelt helyi terméket a pénztár ma nem adja tovább.",
    );
  return ALLOWED;
}

export function unitChangeVerdict(facts: LocalProductFacts): StockRuleVerdict {
  if (!isLocal(facts)) return NOT_LOCAL;
  if (facts.hasNonZeroStock)
    return deny(
      "HAS_STOCK",
      "A terméknek van készlete vagy foglalása, és a mennyiség a régi mértékegységben van. Előbb nullázd le leltárral.",
    );
  if (facts.movementLines > 0)
    return deny(
      "HAS_MOVEMENTS",
      "A terméknek volt készletmozgása: a régi mozgás-sorok mennyisége a régi mértékegységben áll, és az újjal olvasva más lenne (3 db-ból 3 liter). A mértékegységet ezért már nem lehet átírni.",
    );
  if (facts.posSaleLines > 0)
    return deny(
      "HAS_SALES",
      "A terméket már eladták a pénztárban: az eladások sorai a rögzítéskori mértékegységgel értendők, az átírás után más egységet jelentenének. A mértékegységet ezért már nem lehet átírni.",
    );
  return ALLOWED;
}
