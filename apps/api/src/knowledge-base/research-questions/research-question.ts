/**
 * A KUTATÁSI KÉRDÉS (kártya 77f91576, R1; Research Engine stage pilot, Balázs 2026-10-23). A szerkesztő az Áttekintőn kérdez, és
 * megadja a keresőkifejezéseket; a kérdés a meglévő S2 felderítést indítja ezekkel a kifejezésekkel. Eddig a felderítés csak egy
 * kézzel összerakott JSON-bemenettel indult (API vagy CLI), és az Áttekintő egyetlen pilot-projektet ismert.
 *
 * TISZTA: nincs adatbázis és hálózat. A bemenet-építő a felderítés saját ellenőrzésén (`parseDiscoveryInput`) is átmegy: ami innen
 * kijön, azt a felderítés nem utasíthatja vissza alak miatt.
 */

/** A kérdés hossza: egy mondat vagy kettő, nem egy cikk. */
export const QUESTION_MIN = 5;
export const QUESTION_MAX = 500;
/** Kifejezésenként egy OpenAlex- és egy Europe PMC-lekérdezés: öt kifejezés tíz lekérdezés, a felderítés kérés-keretén belül. */
export const MAX_TERMS = 5;
export const TERM_MIN = 2;
export const TERM_MAX = 200;
/** Lekérdezésenként ennyi találat: a pilot forrás-köréhez (terv 9.3) elég, és a szerkesztő szűrési ideje véges. */
export const RESULTS_PER_TERM = 25;

export type ResearchQuestionInput = { question: string; searchTerms: string[] };

/** A kérés törzse, ellenőrizve: minden hiba listázva, semmi nincs kitalálva. */
export function parseResearchQuestion(
  body: unknown,
):
  | { ok: true; value: ResearchQuestionInput }
  | { ok: false; problems: string[] } {
  const raw = (body ?? {}) as Record<string, unknown>;
  const problems: string[] = [];
  const question =
    typeof raw.question === "string"
      ? raw.question.trim().replace(/\s+/g, " ")
      : "";
  if (question.length < QUESTION_MIN || question.length > QUESTION_MAX)
    problems.push(
      `question: ${QUESTION_MIN}-${QUESTION_MAX} karakteres kérdés kell.`,
    );
  const terms = Array.isArray(raw.searchTerms) ? raw.searchTerms : null;
  if (!terms) problems.push("searchTerms: lista kell.");
  const searchTerms: string[] = [];
  for (const [i, term] of (terms ?? []).entries()) {
    const value =
      typeof term === "string" ? term.trim().replace(/\s+/g, " ") : "";
    if (value.length < TERM_MIN || value.length > TERM_MAX)
      problems.push(
        `searchTerms[${i}]: ${TERM_MIN}-${TERM_MAX} karakteres kifejezés kell.`,
      );
    // az OpenAlex-szűrőben a vessző és a | VAGY-t jelent, nem szöveget (parseDiscoveryInput ugyanezt őrzi)
    else if (/[,|]/.test(value))
      problems.push(
        `searchTerms[${i}]: vessző és | nélkül (az OpenAlex-szűrőben ezek VAGY-t jelentenek).`,
      );
    else if (!searchTerms.some((t) => t.toLowerCase() === value.toLowerCase()))
      searchTerms.push(value);
  }
  if (terms && searchTerms.length === 0 && problems.length === 0)
    problems.push("searchTerms: legalább egy kifejezés kell.");
  if (searchTerms.length > MAX_TERMS)
    problems.push(`searchTerms: legfeljebb ${MAX_TERMS} kifejezés.`);
  return problems.length
    ? { ok: false, problems }
    : { ok: true, value: { question, searchTerms } };
}

/** A felderítés bemenete egy kérdésből: a címke a kérdés eleje, kifejezésenként egy OpenAlex- és egy Europe PMC-lekérdezés. */
export function discoveryInputFor(value: ResearchQuestionInput): {
  label: string;
  openalex: { search: string; maxResults: number }[];
  europePmc: { query: string; maxResults: number }[];
} {
  const label =
    value.question.length > 120
      ? `${value.question.slice(0, 119).trimEnd()}…`
      : value.question;
  return {
    label,
    openalex: value.searchTerms.map((search) => ({
      search,
      maxResults: RESULTS_PER_TERM,
    })),
    europePmc: value.searchTerms.map((query) => ({
      query,
      maxResults: RESULTS_PER_TERM,
    })),
  };
}
