/**
 * A HELYI TERMÉK WEBSHOP-KAPCSOLÓI (kártya 94f8e5d0, acrobot 71091, S1). TISZTA SZABÁLY, mint a `local-product-stock-rules.ts`: a tárolóból jövő tényeket kapja, és megmondja, szabad-e,
 * és ha nem, miért. Az ok magyar mondat, a felület szó szerint kiírja.
 *
 *  - WEBSHOPRA FELVÉTEL (`webshopExcluded` igazról hamisra): mindig szabad a helyi terméknek. A termék piszkozatként bekerül a vetítésbe (Medusa draft, sales channel nélkül), eladhatóvá magától nem lesz.
 *  - WEBSHOPBÓL KIZÁRÁS (hamisról igazra): TILOS, ha a termék vásárolható jelölésű, vagy már van Medusa-kötése. A vetítés a kizárt terméket kihagyja, és NEM veszi le a boltból, ami már kint van:
 *    a kizárás után a Medusa-termék változatlanul kint maradna. Ezért előbb le kell venni az eladhatóságot, és a már kivetített terméket ma nem lehet kizárni.
 *  - VÁSÁROLHATÓVÁ TÉTEL (`webshopSellable` hamisról igazra): csak ha a vetítés valóban ki tudja tenni: nincs kizárva, van aktív változata, mindegyiknek van ára és ÁFA-kulcsa, van legalább egy kép,
 *    van elsődleges webshop-kategóriája és webshop-slugja. Minden hiányzót felsorol, nem csak az elsőt. A szabály CSAK az OS-ben felvett (origin LOCAL), Acropora-gazdájú terméket köti: az átvett és a UNAS-termék
 *    eladhatóságát a meglévő útjuk adja, azt ez a szabály nem szigorítja.
 *
 * A TÉNYOLVASÁS egy Serializable tranzakcióban fut az írással, ezért csak a Serializable írók ellen zár (lásd a `product.repository.ts` megjegyzését): egy READ COMMITTED útról közben törölt kép vagy
 * ár a vetítés saját kapuin (`own-price-missing`, nincs aktív változat) még megakad, tehát a kimaradó eset hangos, nem néma.
 */
export interface WebshopFacts {
  origin: string | null;
  catalogAuthority: string | null;
  webshopExcluded: boolean;
  webshopSellable: boolean;
  /** van-e a termékhez Medusa-termék kötés (ExternalReference MEDUSA/Product) */
  hasMedusaLink: boolean;
  activeVariantCount: number;
  /** az aktív változatok közül hánynak nincs bruttó eladási ára */
  unpricedActiveVariants: number;
  /** az aktív változatok közül hánynak nincs ÁFA-kulcsa */
  activeVariantsWithoutVat: number;
  imageCount: number;
  /**
   * van-e elsődleges WEBSHOP-kategóriája (`StoreCategoryProduct`, isPrimary). A belső (UNAS-fa szerinti) elsődleges kategória NEM elég: a vetítés az OS-ben felvett terméknél a webshop-fát használja, és
   * a belső kategóriájú, de webshop-kategória nélküli termék kategória nélkül kerülne a kirakatra (S2c, acrobot 71361, barracuda 71359).
   */
  hasPrimaryWebshopCategory: boolean;
  hasWebshopSlug: boolean;
}

export type WebshopRuleCode = "NOT_LOCAL" | "SELLABLE" | "LINKED" | "NOT_READY";

export type WebshopRuleVerdict =
  | { allowed: true }
  | { allowed: false; code: WebshopRuleCode; message: string };

const ALLOWED: WebshopRuleVerdict = { allowed: true };

const deny = (code: WebshopRuleCode, message: string): WebshopRuleVerdict => ({
  allowed: false,
  code,
  message,
});

export const isLocalForWebshop = (facts: WebshopFacts) =>
  facts.origin === "LOCAL" && facts.catalogAuthority === "ACROPORA";

export function webshopExclusionVerdict(
  facts: WebshopFacts,
  next: boolean,
): WebshopRuleVerdict {
  if (!isLocalForWebshop(facts))
    return deny(
      "NOT_LOCAL",
      "Csak az OS-ben felvett termék webshop-kizárása írható át; a UNAS-termék és az átvett termék nem.",
    );
  if (next === facts.webshopExcluded || !next) return ALLOWED;
  if (facts.webshopSellable)
    return deny(
      "SELLABLE",
      "A termék vásárolható jelölésű: kizárva a vetítés kihagyná, és a bolt oldalán kint maradna. Előbb vedd le a Vásárolható jelölést.",
    );
  if (facts.hasMedusaLink)
    return deny(
      "LINKED",
      "A terméket már kivetítettük a Medusába: kizárás után a vetítés többé nem nyúlna hozzá, és a Medusában változatlanul kint maradna. Ezt ma nem lehet visszacsinálni.",
    );
  return ALLOWED;
}

/** A hiányzó előfeltételek magyarul; üres lista: a termék kitehető. */
export function missingForSale(facts: WebshopFacts): string[] {
  const missing: string[] = [];
  if (facts.webshopExcluded)
    missing.push(
      "a termék ki van zárva a webshopból (előbb vedd fel a webshopra)",
    );
  if (facts.activeVariantCount === 0) missing.push("nincs aktív változata");
  if (facts.unpricedActiveVariants > 0)
    missing.push("nincs megadva a bruttó eladási ár");
  if (facts.activeVariantsWithoutVat > 0)
    missing.push("nincs megadva az ÁFA-kulcs");
  if (facts.imageCount === 0) missing.push("nincs egyetlen képe sem");
  if (!facts.hasPrimaryWebshopCategory)
    missing.push("nincs elsődleges webshop-kategóriája");
  if (!facts.hasWebshopSlug) missing.push("nincs webshop-slugja");
  return missing;
}

export function webshopSellableVerdict(
  facts: WebshopFacts,
): WebshopRuleVerdict {
  if (!isLocalForWebshop(facts)) return ALLOWED;
  const missing = missingForSale(facts);
  if (missing.length === 0) return ALLOWED;
  return deny(
    "NOT_READY",
    `A termék még nem tehető vásárolhatóvá: ${missing.join("; ")}.`,
  );
}
