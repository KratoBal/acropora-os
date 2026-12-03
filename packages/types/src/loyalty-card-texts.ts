/**
 * A TÖRZSKÁRTYA SZÖVEGEI (kártya e295215d; acrobot 65168, Balázs 2026-11-24 óta: minden vevői szöveg egy helyen legyen, a Webshop
 * beállítások Vevői szövegek lapján). A kártya levelének és a telefonos kártyának (Apple Wallet, Google Wallet) minden vevőnek látszó
 * szövege itt áll kulccsal, és ez a MAI szöveg: egy üres beállítás betűre ezt adja. A felülírást az OS tárolja (a webshop nem ismeri
 * a kártyát), a lap pedig a webshop szövegei mellett mutatja, a `torzskartya` csoportban.
 *
 * Csak magyarul: a kártya levele és a pass ma is csak magyar. A `{number}` hely a vevőszám (a kép alternatív szövegében).
 */
export const LOYALTY_CARD_TEXT_GROUP = "torzskartya";

export const LOYALTY_CARD_TEXT_CATALOG = [
  // a levél
  { key: "loyaltyCard.mail.subject", hu: "Az Acropora digitális törzskártyád" },
  {
    key: "loyaltyCard.mail.heading",
    hu: "Az Acropora digitális törzskártyád",
  },
  { key: "loyaltyCard.mail.greeting", hu: "Szia!" },
  {
    key: "loyaltyCard.mail.intro",
    hu: "Ez a törzskártyád. Fizetéskor mutasd meg a pultnál ezt a QR-kódot, vagy mondd be a vevőszámodat, és a vásárlás után járó pontok a kártyádra kerülnek.",
  },
  {
    key: "loyaltyCard.mail.qrAlt",
    hu: "Törzskártya QR-kód: {number}",
  },
  { key: "loyaltyCard.mail.numberLabel", hu: "Vevőszámod:" },
  {
    key: "loyaltyCard.mail.appleButton",
    hu: "Hozzáadás az Apple Wallethez",
  },
  { key: "loyaltyCard.mail.googleButton", hu: "Mentés a Google Walletbe" },
  {
    key: "loyaltyCard.mail.webshopNote",
    hu: "A pontjaid közösek a webshoppal: ha a webshopban ezzel az e-mail-címmel regisztrálsz, ott is látod és beválthatod őket.",
  },
  // az újraküldött kártya-levél egy sora (kártya ec749b25): a pass frissíthetővé vált, a régit újra kell adni a Wallethez
  {
    key: "loyaltyCard.mail.refreshNote",
    hu: "A kártya frissült: ha már hozzáadtad a telefonodhoz, töröld, és add hozzá újra az alábbi gombbal, hogy a későbbi változásai is megjelenjenek.",
  },
  { key: "loyaltyCard.mail.signature", hu: "Acropora" },
  // a telefonos kártya (Apple Wallet és Google Wallet)
  { key: "loyaltyCard.pass.organization", hu: "Acropora" },
  { key: "loyaltyCard.pass.name", hu: "Acropora törzskártya" },
  { key: "loyaltyCard.pass.logoText", hu: "Acropora" },
  { key: "loyaltyCard.pass.numberLabel", hu: "Vevőszám" },
  { key: "loyaltyCard.pass.nameLabel", hu: "Név" },
  {
    key: "loyaltyCard.pass.backTitle",
    hu: "Az Acropora digitális törzskártyád",
  },
  {
    key: "loyaltyCard.pass.backText",
    hu: "A pénztárnál mutasd meg a vonalkódot, a vevőszámodat pedig a webshopban is megadhatod. A pontjaidat a bolt és a webshop közösen gyűjti.",
  },
] as const;

export type LoyaltyCardTextKey =
  (typeof LOYALTY_CARD_TEXT_CATALOG)[number]["key"];

/** A kártya minden szövege, kulcsonként: a beállítás és az alapértelmezés összefésülve. */
export type LoyaltyCardTexts = Readonly<Record<LoyaltyCardTextKey, string>>;

export const LOYALTY_CARD_TEXT_DEFAULTS: LoyaltyCardTexts = Object.freeze(
  Object.fromEntries(
    LOYALTY_CARD_TEXT_CATALOG.map((entry) => [entry.key, entry.hu]),
  ),
) as LoyaltyCardTexts;

export function isLoyaltyCardTextKey(key: string): key is LoyaltyCardTextKey {
  return Object.prototype.hasOwnProperty.call(LOYALTY_CARD_TEXT_DEFAULTS, key);
}

/**
 * A TÖRZSKÁRTYA KÉPEI A WALLET-BEN (kártya 55864e4c, acrobot 65186): egy sávkép az Apple pass-on és egy főkép a Google kártyán, a
 * Vevői szövegek lap Törzskártya csoportjából cserélhetők. ALAPBÓL NINCS KÉP: a kártya a mai kinézettel megy ki. A feltöltött képet a
 * szerver a hely méretére vágja (fedő méretezés, középre), PNG-ként tárolja, és a metaadatát eldobja.
 *
 * A méretek forrása (lekérve 2026-12-02; a fogadó oldal kivonatoló modellel olvasta, a kulcsszámokat érdemes az élő oldalon is megnézni):
 *   Apple, Wallet Developer Guide (Pass Design and Creation, 2018-01-16): a strip.png a primary mezők mögött áll; iPhone 6 és újabb
 *   készüléken tárolókártyánál 375 x 123 pont; 1x, 2x és 3x változat kell. A kép a helyhez méretezve, arányt tartva töltődik ki, és a
 *   kilógó rész levágódik. Apple Watch-on nem látszik.
 *   Google, Wallet brand guidelines (Hero images): PNG, ajánlott 1032 x 812 képpont (kb. 5:4), a kártya teljes szélességében látszik
 *   (LoyaltyClass.heroImage: "The image will display at 100% width"); a heroImage.sourceUri.uri egy séma-val rendelkező cím.
 */
export const LOYALTY_CARD_IMAGE_SLOTS = [
  {
    slot: "apple-strip",
    title: "Apple Wallet sávkép",
    description:
      "A kártya előlapján a vevőszám mögött látszik, széles sáv (3:1 körüli arány); a szélei levágódhatnak. Apple Watch-on nem látszik.",
    width: 1125,
    height: 369,
  },
  {
    slot: "google-hero",
    title: "Google Wallet főkép",
    description:
      "A kártya tetején, a teljes szélességben látszik; majdnem négyzetes kép való (5:4 arány). Átlátszó PNG-nél a kártya háttere átlátszik.",
    width: 1032,
    height: 812,
  },
] as const;

export type LoyaltyCardImageSlot =
  (typeof LOYALTY_CARD_IMAGE_SLOTS)[number]["slot"];

export function isLoyaltyCardImageSlot(
  slot: string,
): slot is LoyaltyCardImageSlot {
  return LOYALTY_CARD_IMAGE_SLOTS.some((entry) => entry.slot === slot);
}

/** Egy hely állapota a lapon: van-e kép, és melyik (a lenyomata a gyorsítótár-törőhöz). */
export type LoyaltyCardImageInfo = {
  slot: LoyaltyCardImageSlot;
  present: boolean;
  sha256: string | null;
  updatedAt: string | null;
};
