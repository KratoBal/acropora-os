import type { BillingNumberPrefixFacet } from "@acropora/types";

/**
 * A SZÁMLASZÁM ELŐTAGJA (Luca, 2026-12-16, a kimenő számlák listájának szűrője): a szám elején álló betűcsoport, a kötőjellel kapcsolt betűcsoportokkal
 * együtt. `ACRW-2026/00515` → `ACRW`, `E-CRPR-2026-7` → `E-CRPR`, `D-CRPR-2026-3` → `D-CRPR`, `TESZT-2026-0F8D40B6` → `TESZT`; a kötőjel után álló szám
 * (az évszám) már nem része. Nincs beégetett lista: a választék a meglévő számokból épül, ezért egy új előtag magától megjelenik.
 */
const PREFIX = /^[A-Za-z]+(?:-[A-Za-z]+)*/;
/** A kérésben megengedett előtag alakja (ugyanez, nagybetűsítve). */
const PREFIX_FULL = /^[A-Za-z]+(?:-[A-Za-z]+)*$/;
/** Ennyi előtagot lehet egyszerre választani (a lekérdezés `OR`-ja ne nőhessen korlátlanul). */
export const MAX_SELECTED_PREFIXES = 20;

export function numberPrefixOf(
  number: string | null | undefined,
): string | null {
  const found = PREFIX.exec((number ?? "").trim());
  return found ? found[0].toUpperCase() : null;
}

/** A kérés vesszős szövegéből a választott előtagok: nagybetűsítve, egyszer, érvénytelen alakú nélkül. */
export function parseNumberPrefixes(raw: string | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const value = part.trim().toUpperCase();
    if (PREFIX_FULL.test(value) && !out.includes(value)) out.push(value);
  }
  return out.slice(0, MAX_SELECTED_PREFIXES);
}

/**
 * A VÁLASZTÉK: az előtagok és a darabszámuk, ábécében. A saját számok és a külső számok együtt, egy szám (a saját számla feed-ikre is) egyszer,
 * ahogy a lista sem mutatja kétszer (`withoutOwnTwins`).
 */
export function numberPrefixFacets(
  ownNumbers: readonly (string | null)[],
  externalNumbers: readonly (string | null)[],
): BillingNumberPrefixFacet[] {
  const own = new Set(ownNumbers.filter((n): n is string => Boolean(n)));
  const counts = new Map<string, number>();
  for (const number of [
    ...own,
    ...externalNumbers.filter((n): n is string => Boolean(n) && !own.has(n!)),
  ]) {
    const prefix = numberPrefixOf(number);
    if (prefix) counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  return [...counts]
    .map(([prefix, count]) => ({ prefix, count }))
    .sort((a, b) => a.prefix.localeCompare(b.prefix, "hu"));
}

/**
 * A SZŰRŐ AZ ADATBÁZISBAN: a szám a választott előtagok egyikével KEZDŐDIK, és NEM egy hosszabb, ismert előtaggal, ami a választottal kezdődik
 * (a `CRPR` kiválasztása ne hozza az `CRPRX-…` számokat; az `E` ne hozza az `E-CRPR`-t). A kis- és nagybetű mindegy. `null`, ha nincs választott előtag.
 * A szám nélküli sor (vázlat) a kezdődik-feltételen kiesik.
 */
export function numberPrefixWhere<W>(
  field: "invoiceNumber" | "documentNumber",
  selected: readonly string[],
  known: readonly string[],
): { OR: W[] } | null {
  if (selected.length === 0) return null;
  // a két modell where-je szerkezetre azonos (egy szöveges mező), a hívó adja meg a típusát
  const starts = (value: string) =>
    ({
      [field]: { startsWith: value, mode: "insensitive" as const },
    }) as W;
  return {
    OR: selected.map((prefix) => {
      const longer = known.filter(
        (other) =>
          other.length > prefix.length &&
          other.toUpperCase().startsWith(prefix.toUpperCase()) &&
          !selected.includes(other.toUpperCase()),
      );
      return longer.length
        ? ({
            AND: [starts(prefix), { NOT: { OR: longer.map(starts) } }],
          } as W)
        : starts(prefix);
    }),
  };
}
