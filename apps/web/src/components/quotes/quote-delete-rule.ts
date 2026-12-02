import type { QuoteDetailDto } from "@acropora/types";

/**
 * A TÖRLÉS SZABÁLYA AZ OLDALON (Luca 2026-12-02, acrobot 64913): ugyanaz, amit a szerver (`QuoteLifecycleService.deleteDraft`) ellenőriz, hogy
 * a Törlés kártya ott álljon, ahol működik, és ahol nem, mondja meg, miért nem és mi a teendő. A szerver dönt; ez csak a megjelenítés.
 *
 * Törölhető az az ajánlat, ami SOSEM MENT KI: a státusza Piszkozat vagy Visszavonva (Luca 2026-12-02, 672b8462: a visszavont is eltűnhet, ha
 * az ügyfél sosem látta), nincs elfogadás, levél, átadás, és nincs más esemény, mint a létrehozás, egy új verzió, egy publikálás és a
 * visszavonás (a publikálás csak zárolt tervezet PDF-fel: az ügyfél addig nem látta, amíg el nem küldik,
 * és a küldés vagy a link nyom hagy). A publikált verziók a rögzített PDF-jükkel együtt törlődnek.
 */
const DELETABLE_EVENTS = new Set([
  "CREATED",
  "VERSION_CREATED",
  "PUBLISHED",
  "CANCELLED",
]);

export type QuoteDeleteVerdict =
  | { deletable: true; publishedVersions: number }
  | { deletable: false; reason: string };

export function quoteDeleteVerdict(quote: QuoteDetailDto): QuoteDeleteVerdict {
  if (quote.status !== "DRAFT" && quote.status !== "CANCELLED")
    return {
      deletable: false,
      reason:
        "Ez az ajánlat már kiment az ügyfélnek, vagy lezárult, ezért nem törölhető. Ha nem kell, vond vissza a Továbbiak menüben (Visszavonás).",
    };
  const wentOut =
    quote.acceptances.length > 0 ||
    quote.deliveries.length > 0 ||
    Boolean(quote.handoff) ||
    quote.events.some((event) => !DELETABLE_EVENTS.has(event.kind));
  if (wentOut)
    return {
      deletable: false,
      reason: `Ehhez az ajánlathoz már tartozik levél, elfogadási link, elfogadás vagy átadás, ezért nem törölhető.${
        quote.status === "CANCELLED"
          ? ""
          : " Ha nem kell, vond vissza a Továbbiak menüben (Visszavonás)."
      }`,
    };
  return {
    deletable: true,
    publishedVersions: quote.versions.filter((v) => v.status !== "DRAFT")
      .length,
  };
}
