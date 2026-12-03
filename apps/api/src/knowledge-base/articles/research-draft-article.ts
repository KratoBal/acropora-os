import { splitSentences } from "@acropora/knowledge-base";

import { draftSlug, draftTitle } from "./conclusion-article-draft.js";

/**
 * ELLENŐRIZETLEN KUTATÁSI VÁZLATBÓL CIKKVÁZLAT (kártya 77f91576, R3; Balázs 2026-12-01 15:46 UTC, acrobot 64479). A B mód
 * gyors vázlata (külső forrásokból írt modell-szöveg) a Tartalomba kerülhet, de ELLENŐRIZETLENKÉNT: a cikk tudáscikkként
 * születik, hivatkozás nélkül, tehát egyetlen mondata sem áll ellenőrzött állításon. Amíg a szerkesztő minden mondatát
 * ellenőrzött állításra vagy jóváhagyott következtetésre nem hivatkozza (vagy indokkal nem szakmainak jelöli), a
 * jóváhagyási kapu nem engedi tovább, és a pilotban publikálni sem lehet.
 *
 * TISZTA: nincs adatbázis. A tartalom:
 *   cím      a kutatási kérdés (legfeljebb 120 jel);
 *   kivonat  az összefoglaló első mondata (legfeljebb 300 jel);
 *   törzs    az összefoglaló bekezdései, az állítás-jelölők (`[[claim:c1]]`) nélkül, majd „Források” lista: szerző, év,
 *            cím, folyóirat. Minden szöveg escape-elve, csak elemtartalomba; link nincs (a forrás a vázlat lapján áll).
 */
export const UNVERIFIED_EXCERPT_MAX = 300;
export const UNVERIFIED_SOURCES_MAX = 10;

export interface UnverifiedDraftSource {
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
}

export interface UnverifiedArticleDraft {
  title: string;
  slug: string;
  excerpt: string;
  bodyHtml: string;
}

const CLAIM_MARKER = /\[\[claim:[A-Za-z0-9_-]{1,64}\]\]/gu;

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const clean = (text: string) =>
  text
    .replace(CLAIM_MARKER, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ ([.,;:!?])/g, "$1")
    .trim();

/** A forrás egy sora: „Kovács és mtsai, 2021: Cím. Folyóirat.” */
export function sourceLine(source: UnverifiedDraftSource): string {
  const authors = source.authors.filter((a) => a.trim());
  const who =
    authors.length === 0
      ? "Szerző nélkül"
      : authors.length === 1
        ? authors[0]!.trim()
        : `${authors[0]!.trim()} és mtsai`;
  const title = source.title.trim().replace(/[.\s]+$/, "");
  const venue = source.venue?.trim().replace(/[.\s]+$/, "");
  return `${who}, ${source.year ?? "év nélkül"}: ${title}.${venue ? ` ${venue}.` : ""}`;
}

/** Az összefoglaló a modell kimenete, a források a vázlat sorai; a kettőből a szerkesztő kiindulópontja. */
export function unverifiedArticleDraft(input: {
  question: string;
  summary: string;
  sources: readonly UnverifiedDraftSource[];
  /** A slug egyedi utótagja: az új tartalom-tétel azonosítója. */
  slugSuffix: string;
}): UnverifiedArticleDraft {
  const title = draftTitle(input.question);
  const paragraphs = input.summary
    .split(/\n{2,}/)
    .map(clean)
    .filter(Boolean);
  const first = splitSentences(paragraphs.join("\n"))[0] ?? "";
  const excerpt =
    first.length > UNVERIFIED_EXCERPT_MAX
      ? `${first.slice(0, UNVERIFIED_EXCERPT_MAX - 1).trimEnd()}…`
      : first;
  const sources = input.sources
    .filter((s) => s.title.trim())
    .slice(0, UNVERIFIED_SOURCES_MAX);
  const bodyHtml = [
    ...paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`),
    ...(sources.length
      ? [
          "<h2>Források</h2>",
          `<ul>${sources.map((s) => `<li>${escapeHtml(sourceLine(s))}</li>`).join("")}</ul>`,
        ]
      : []),
  ].join("");
  return {
    title,
    slug: draftSlug(title, input.slugSuffix),
    excerpt,
    bodyHtml,
  };
}

/** A vázlat `sources` JSON-ja, ahogy a felderítés írta; ami nem ilyen alakú, kimarad. */
export function draftSourcesOf(json: unknown): UnverifiedDraftSource[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return [];
    const s = item as Record<string, unknown>;
    if (typeof s.title !== "string") return [];
    return [
      {
        title: s.title,
        authors: Array.isArray(s.authors)
          ? s.authors.filter((a): a is string => typeof a === "string")
          : [],
        year: typeof s.year === "number" ? s.year : null,
        venue: typeof s.venue === "string" ? s.venue : null,
      },
    ];
  });
}
