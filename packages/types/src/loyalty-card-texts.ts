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
