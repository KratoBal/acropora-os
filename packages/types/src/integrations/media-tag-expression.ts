import {
  MEDIA_TAG_KINDS,
  isMediaTagKey,
  mediaTaxonWithDescendants,
  type MediaTagKind,
} from "./media-tags.js";

/**
 * A TAG EXPRESSION (card 5fe0bd74): several tags together, ALL of them on a picture or ANY of them. The Mediatár search uses it today,
 * and the collections (card b4058c7e) will keep one each, so it lives here, apart from any controller: the web writes it, the API reads
 * and evaluates it, the same text both ways.
 *
 *   in the address   tags=TAXON:ACROPORA,SCENE:AKVARIUM&match=all
 *   a term           <KIND>:<KEY>; a taxon term finds everything under it (a genus its species, the v2 list), the other kinds their key
 *
 * At most ten terms, each once. A term whose key is not on its list finds nothing: under `all` the whole expression then finds nothing,
 * under `any` it only adds nothing.
 */
export const MEDIA_TAG_MATCHES = ["all", "any"] as const;
export type MediaTagMatch = (typeof MEDIA_TAG_MATCHES)[number];

export const MEDIA_TAG_EXPRESSION_MAX_TERMS = 10;

export interface MediaTagTerm {
  kind: MediaTagKind;
  key: string;
}

export interface MediaTagExpression {
  match: MediaTagMatch;
  terms: MediaTagTerm[];
}

const TERM = /^([A-Z]+):([A-Z0-9_]{1,80})$/;

/**
 * `TAXON:ACROPORA,SCENE:AKVARIUM` as terms, in their order, each once. Null for a text that is not such a list (an empty one, a wrong
 * shape, an unknown kind, more than ten terms): the caller says why, it never guesses.
 */
export function parseMediaTagTerms(text: string): MediaTagTerm[] | null {
  const parts = text.split(",").map((part) => part.trim());
  if (parts.length === 0 || parts.some((part) => part === "")) return null;
  const terms: MediaTagTerm[] = [];
  for (const part of parts) {
    const match = TERM.exec(part);
    if (!match || !(MEDIA_TAG_KINDS as readonly string[]).includes(match[1]!))
      return null;
    const term = { kind: match[1] as MediaTagKind, key: match[2]! };
    if (!terms.some((t) => t.kind === term.kind && t.key === term.key))
      terms.push(term);
  }
  return terms.length > MEDIA_TAG_EXPRESSION_MAX_TERMS ? null : terms;
}

export function formatMediaTagTerms(terms: readonly MediaTagTerm[]): string {
  return terms.map((term) => `${term.kind}:${term.key}`).join(",");
}

/**
 * THE FILE-NAME ORDER'S KEY, one for every path (card 5fe0bd74): the library search orders by it in memory, and the tag search's
 * database orders by the same key stored with the picture's facts, so the two never disagree. Lower case, accents off (á as a), and
 * every run of digits padded to 12, so IMG_9 comes before IMG_10, as a person reads it.
 */
export function mediaFileNameSortKey(fileName: string): string {
  return fileName
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\d+/g, (digits) => digits.padStart(12, "0"));
}

/** The keys one term finds: a taxon with everything under it, another kind its own key when it is on the list, else none. */
export function mediaTagTermKeys(term: MediaTagTerm): string[] {
  if (term.kind === "TAXON") return mediaTaxonWithDescendants(term.key);
  return isMediaTagKey(term.kind, term.key) ? [term.key] : [];
}
