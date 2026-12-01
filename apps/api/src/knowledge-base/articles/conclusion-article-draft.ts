import { ARTICLE_LIMITS, ARTICLE_SLUG } from "@acropora/types";
import { splitSentences } from "@acropora/knowledge-base";

import { articleText } from "./article-citation.js";

/**
 * A JÓVÁHAGYOTT KÖVETKEZTETÉSBŐL CIKKVÁZLAT (kártya 77f91576, R2; Research Engine stage pilot, Balázs 2026-10-23). Az ellenőrzött
 * út kimenete: a szerkesztő egy APPROVED következtetésből egy gombbal kap egy cikkvázlatot a Tartalomban, a hivatkozásokkal előre
 * kitöltve, ahelyett hogy minden mondatot kézzel hivatkozna. A vázlat a szerkesztő kiindulópontja, nem kész cikk: a megfogalmazás,
 * a csatorna és a jóváhagyás a mai úton megy.
 *
 * TISZTA: nincs adatbázis. A hivatkozás CSAK olyan mondatra megy, amely a cikk szövegében a hivatkozás-ellenőrző saját bontása
 * szerint (`articleText` + `splitSentences`) pontosan így áll; ugyanazt a mondatot kétszer ugyanarra nem hivatkozza.
 *
 * A tartalom:
 *   cím        a következtetés szövege (a tartalom-tétel címe, legfeljebb 120 jel);
 *   kivonat    a következtetés szövege, mondatonként a következtetésre hivatkozva;
 *   törzs      az indoklás (a következtetésre hivatkozva), majd „A következtetés alapjai” lista: soronként egy VERIFIED állítás
 *              címe (a tudástár saját címe: hatás, irány, mennyiség), az állításra hivatkozva.
 *
 * VIDEÓ-FORGATÓKÖNYV (R4, acrobot 64265, A változat): ugyanaz a tartalom és ugyanazok a hivatkozások, jelenetekre bontva. A
 * jelenet a törzs alcíme, a narráció alatta a bekezdés: 1. a következtetés, 2. az indoklás, 3. az alapok (állításonként egy
 * narrációs sor). A jelenetcím nem szakmai állítás, ezért hivatkozás nélkül marad: a szerkesztő jelöli, mint a cikk alcímét.
 * A címben nincs „1.” alakú sorszám, mert a hivatkozás-ellenőrző a sor eleji „N. ” jelet listajelként levágná.
 */
export const DRAFT_TITLE_MAX = 120;

/** A vázlat kimenete: a tartalom-tétel csatornája. */
export const DRAFT_FORMATS = ["ARTICLE", "VIDEO_SCRIPT"] as const;
export type DraftFormat = (typeof DRAFT_FORMATS)[number];

/** A kérés `format` mezője: hiányzik → cikk; ismeretlen érték → `null` (a hívó elutasítja). */
export function draftFormat(value: unknown): DraftFormat | null {
  if (value === undefined || value === null) return "ARTICLE";
  return (DRAFT_FORMATS as readonly unknown[]).includes(value)
    ? (value as DraftFormat)
    : null;
}

export interface DraftClaim {
  id: string;
  /** A tudástár címe (`ClaimStoreRepository.detail(...).title`). */
  title: string;
}

export interface DraftCitation {
  sentence: string;
  kind: "CLAIM" | "CONCLUSION";
  targetId: string;
}

export interface ConclusionArticleDraft {
  title: string;
  slug: string;
  excerpt: string;
  bodyHtml: string;
  citations: DraftCitation[];
}

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** A szöveg egy-egy sora mondatként: a végére pont, ha nincs írásjel (a lista-sor is mondat a hivatkozás-ellenőrzőnek). */
const asSentence = (text: string) => {
  const t = text.trim().replace(/\s+/g, " ");
  return /[.!?…]["”»)]?$/u.test(t) ? t : `${t}.`;
};

/** Ékezet nélküli, kisbetűs, kötőjeles webcím, a végén egy egyedi utótaggal (a slug egyedi a cikkek között). */
export function draftSlug(title: string, suffix: string): string {
  const tail =
    suffix
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(-8) || "vazlat";
  const base = title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, ARTICLE_LIMITS.slug - tail.length - 1)
    .replace(/-+$/g, "");
  const slug = base ? `${base}-${tail}` : `kovetkeztetes-${tail}`;
  if (!ARTICLE_SLUG.test(slug))
    throw new Error(`draftSlug: érvénytelen slug: ${slug}`);
  return slug;
}

/** A tartalom-tétel címe: a következtetés szövege, legfeljebb 120 jelen. */
export function draftTitle(conclusionText: string): string {
  const text = conclusionText.trim().replace(/\s+/g, " ");
  return text.length > DRAFT_TITLE_MAX
    ? `${text.slice(0, DRAFT_TITLE_MAX - 1).trimEnd()}…`
    : text;
}

export function conclusionArticleDraft(input: {
  conclusion: { id: string; text: string; reasoning: string };
  claims: readonly DraftClaim[];
  /** A slug egyedi utótagja: az új tartalom-tétel azonosítója (egy következtetésből több vázlat is készülhet). */
  slugSuffix: string;
  /** Cikk (alapértelmezés) vagy videó-forgatókönyv. */
  format?: DraftFormat;
}): ConclusionArticleDraft {
  const { conclusion } = input;
  const text = conclusion.text.trim().replace(/\s+/g, " ");
  const title = draftTitle(conclusion.text);
  const excerpt = text;
  const reasoning = conclusion.reasoning
    .split(/\n{2,}/)
    .map((p) => p.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const claimLines = input.claims.map((c) => ({
    id: c.id,
    line: asSentence(c.title),
  }));
  const paragraphs = (lines: readonly string[]) =>
    lines.map((p) => `<p>${escapeHtml(p)}</p>`);
  const bodyHtml = (
    input.format === "VIDEO_SCRIPT"
      ? [
          "<h2>Jelenet 1: a következtetés</h2>",
          ...paragraphs([text]),
          "<h2>Jelenet 2: az indoklás</h2>",
          ...paragraphs(reasoning),
          ...(claimLines.length
            ? [
                "<h2>Jelenet 3: a következtetés alapjai</h2>",
                ...paragraphs(claimLines.map((c) => c.line)),
              ]
            : []),
        ]
      : [
          ...paragraphs(reasoning),
          ...(claimLines.length
            ? [
                "<h2>A következtetés alapjai</h2>",
                `<ul>${claimLines.map((c) => `<li>${escapeHtml(c.line)}</li>`).join("")}</ul>`,
              ]
            : []),
        ]
  ).join("");

  // a hivatkozás-ellenőrző ezt a szöveget bontja mondatokra: csak ami benne pontosan így áll, az kap hivatkozást
  const present = new Set(
    splitSentences(articleText({ title, excerpt, bodyHtml })),
  );
  const citations: DraftCitation[] = [];
  const seen = new Set<string>();
  const cite = (
    segment: string,
    kind: DraftCitation["kind"],
    targetId: string,
  ) => {
    for (const sentence of splitSentences(segment)) {
      const key = `${sentence}\u001f${targetId}`;
      if (!present.has(sentence) || seen.has(key)) continue;
      seen.add(key);
      citations.push({ sentence, kind, targetId });
    }
  };
  cite(excerpt, "CONCLUSION", conclusion.id);
  for (const p of reasoning) cite(p, "CONCLUSION", conclusion.id);
  for (const c of claimLines) cite(c.line, "CLAIM", c.id);
  return {
    title,
    slug: draftSlug(title, input.slugSuffix),
    excerpt,
    bodyHtml,
    citations,
  };
}
