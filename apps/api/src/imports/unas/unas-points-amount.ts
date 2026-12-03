/**
 * A UNAS-PONTEGYENLEG TIZEDES (acrobot 65561, kártya 5cb844bf). A UNAS törtpontot is tárol (élesen 126 vevőnél: 902.7, 1574.7,
 * tizedesponttal), és a `setCustomer` ABSZOLÚT értéket ír: egy lefelé kerekítés minden íráskor elvenné a vevő törtpontját, egy
 * felfelé kerekítés ajándékozna. Ezért az egyenleget pontosan olvassuk, pontosan tároljuk (`Decimal(12,2)`) és pontosan írjuk
 * vissza; a felület mutatja lefelé kerekítve, egészként.
 *
 * A számolás SZÁZADOKBAN megy (egész számokon), hogy 902.7 + 27 pontosan 929.7 legyen, és a visszaolvasott "929.7" egyezzen vele:
 * a lebegőpontos összeg (929.7000000000001) egy pontos összevetésnél hamis ELTÉRÉST adna. A UNAS saját lebegőpontos maradékát
 * (1265.2925, 0.400000000001) az olvasás kerekíti századra, lásd `parseUnasPoints`.
 */

/** Az OS ennyi tizedesre tárol és ír; a UNAS ennél többet is adhat (lebegőpontos maradék), azt erre kerekítjük. */
export const UNAS_POINTS_DECIMALS = 2;

/** Egy szám szövegként: előjel, egész rész, tetszőleges tizedes, és exponens (a UNAS "-4.54747350886E-13"-at is ad). */
const POINTS_TEXT = /^[-+]?\d+(\.\d+)?([eE][-+]?\d+)?$/;

/** Ennél nagyobb egyenleg nem fér a `Decimal(12,2)`-be (tíz egészjegy): ismeretlen, nem csonkított. */
const POINTS_LIMIT = 1e10;

/**
 * Egy `PointsAccount/Balance` szövegből: a szám SZÁZADRA KEREKÍTVE, `null`, ha üres, `undefined`, ha nem szám (vessző, betű) vagy
 * túl nagy. A hívó dönti el, mit jelent az ismeretlen (a szinkron kihagyja, a kassza elutasítja).
 *
 * A UNAS LEBEGŐPONTOS MARADÉKOT IS TÁROL (acrobot 65616, élesen három vevő): "0.400000000001", "1265.2925", és a nulla körüli
 * "-4.54747350886E-13". Ezek az OS-nek ugyanazok, mint a századra kerekített értékük (0.4, 1265.29, 0): a tárolás, a jóváírás és a
 * visszaírás századokban megy, és a visszaolvasás (`samePoints`) is századra kerekítve vet össze, tehát egy kiírt 1292.29 és a
 * UNAS-ból visszajövő "1292.2900000001" egy egyenleg, nem ELTÉRÉS. A negatív nulla nulla, nem negatív egyenleg.
 */
export function parseUnasPoints(raw: string): number | null | undefined {
  const text = raw.trim();
  if (text === "") return null;
  if (!POINTS_TEXT.test(text)) return undefined;
  const value = Number(text);
  if (!Number.isFinite(value) || Math.abs(value) >= POINTS_LIMIT)
    return undefined;
  // a századra kerekített érték; a `+ 0` a negatív nullát (-4.5E-13 -> -0) nullává teszi
  return pointsCents(value) / 100 + 0;
}

/** Az érték századokban, egészként: ezen megy minden összeadás és összevetés. */
export const pointsCents = (value: number): number => Math.round(value * 100);

/** Két egyenleg (vagy egyenleg és pont) összege, pontosan, legfeljebb 2 tizedesre. */
export const addPoints = (a: number, b: number): number =>
  (pointsCents(a) + pointsCents(b)) / 100;

/** Két egyenleg ugyanaz-e, századra (a visszaolvasás és az újrapróbálás döntése). */
export const samePoints = (a: number, b: number): boolean =>
  pointsCents(a) === pointsCents(b);

/** Írható-e: véges, nem negatív, és legfeljebb 2 tizedes (a századra kerekített érték önmaga). */
export function isWritableUnasPoints(value: number): boolean {
  return (
    Number.isFinite(value) &&
    value >= 0 &&
    value < 1e10 &&
    Math.abs(value * 100 - pointsCents(value)) < 1e-6
  );
}

/** A `setCustomer` `Balance` szövege: tizedesponttal, a fölösleges nullák nélkül ("929.7", "1000"), soha nem exponenssel. */
export function formatUnasPoints(value: number): string {
  const cents = pointsCents(value);
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const fraction = abs % 100;
  if (fraction === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(fraction).padStart(2, "0").replace(/0$/, "")}`;
}

/** Egy tárolt `Decimal(12,2)` oszlop számként (a Prisma `Decimal`-ja vagy `null`). */
export const pointsFromColumn = (
  value: { toString(): string } | null,
): number | null => (value === null ? null : Number(value.toString()));
