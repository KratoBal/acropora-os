/**
 * A UNAS-PONTEGYENLEG TIZEDES (acrobot 65561, kártya 5cb844bf). A UNAS törtpontot is tárol (élesen 126 vevőnél: 902.7, 1574.7,
 * tizedesponttal), és a `setCustomer` ABSZOLÚT értéket ír: egy lefelé kerekítés minden íráskor elvenné a vevő törtpontját, egy
 * felfelé kerekítés ajándékozna. Ezért az egyenleget pontosan olvassuk, pontosan tároljuk (`Decimal(12,2)`) és pontosan írjuk
 * vissza; a felület mutatja lefelé kerekítve, egészként.
 *
 * A számolás SZÁZADOKBAN megy (egész számokon), hogy 902.7 + 27 pontosan 929.7 legyen, és a visszaolvasott "929.7" egyezzen vele:
 * a lebegőpontos összeg (929.7000000000001) egy pontos összevetésnél hamis ELTÉRÉST adna.
 */

/** Legfeljebb ennyi tizedes; több tizedesű vagy nem szám alakú érték ismeretlen. */
export const UNAS_POINTS_DECIMALS = 2;

const POINTS_TEXT = /^-?\d{1,10}(\.\d{1,2})?$/;

/**
 * Egy `PointsAccount/Balance` szövegből: a szám (legfeljebb 2 tizedes, tizedesponttal), `null`, ha üres, `undefined`, ha nem ilyen
 * alakú (vessző, három tizedes, betű). A hívó dönti el, mit jelent az ismeretlen (a szinkron kihagyja, a kassza elutasítja).
 */
export function parseUnasPoints(raw: string): number | null | undefined {
  const text = raw.trim();
  if (text === "") return null;
  return POINTS_TEXT.test(text) ? Number(text) : undefined;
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
