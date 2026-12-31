/**
 * A POS ELADÁSLISTA NAPTARTOMÁNYA (Balázs, 2026-12-16): a `GET /pos/sales` `createdFrom` (zárt) és `createdTo` (nyílt) határa a
 * BUDAPESTI napok határa, ugyanaz, mint az Összesítőé, tehát a listán ugyanaz az eladás ugyanarra a napra esik, mint ott. A kezdő nap 00:00-ja
 * és a záró nap UTÁNI nap 00:00-ja (budapesti idő) egy-egy időpont (ISO); nyári és téli időszámítás mellett is a helyes.
 */
const PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Budapest",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Igaz, ha a szöveg létező naptári nap (`2026-12-16`). */
export function isCalendarDay(value: string | null | undefined): boolean {
  const m = DAY.exec(value ?? "");
  if (!m) return false;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return date.toISOString().slice(0, 10) === value;
}

/** A nap eltolva: `shiftDay("2026-12-31", 1)` az `2027-01-01`. */
export function shiftDay(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** A budapesti nap 00:00-jának időpontja (ISO). */
export function budapestDayStart(day: string): string {
  const m = DAY.exec(day);
  if (!m) throw new Error(`A nap alakja ÉÉÉÉ-HH-NN: ${day}`);
  const midnightUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Budapest UTC+1 vagy UTC+2: az az időpont, ahol a budapesti óra a nap 00:00-ja
  for (const offsetHours of [1, 2]) {
    const candidate = midnightUtc - offsetHours * 3_600_000;
    const parts = Object.fromEntries(
      PARTS.formatToParts(new Date(candidate)).map((p) => [p.type, p.value]),
    );
    if (
      `${parts.year}-${parts.month}-${parts.day}` === day &&
      parts.hour === "00" &&
      parts.minute === "00"
    )
      return new Date(candidate).toISOString();
  }
  throw new Error(`Nincs budapesti éjfél ezen a napon: ${day}`);
}

/** A `from`..`to` (mindkettő benne van) napok `createdFrom` / `createdTo` határa. */
export function budapestDayBounds(
  from: string,
  to: string,
): { createdFrom: string; createdTo: string } {
  return {
    createdFrom: budapestDayStart(from),
    createdTo: budapestDayStart(shiftDay(to, 1)),
  };
}
