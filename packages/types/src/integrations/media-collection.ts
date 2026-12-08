import {
  MEDIA_TAG_KINDS,
  isMediaTagKey,
  type MediaTagKind,
} from "./media-tags.js";
import {
  MEDIA_TAG_EXPRESSION_MAX_TERMS,
  MEDIA_TAG_MATCHES,
  mediaTagTermKeys,
  type MediaTagExpression,
  type MediaTagTerm,
} from "./media-tag-expression.js";

/**
 * THE MEDIA COLLECTIONS (card b4058c7e, task os-mediatar-gyujtemenyek; Balázs 2026-12-08 08:52 UTC: virtual folders from the tags, with a manual override).
 *
 * A COLLECTION is a saved TAG EXPRESSION (`MediaTagExpression`, nautilus's, card 5fe0bd74: the filter of the search, ONE engine, not two) plus two hand lists.
 * A picture is in it when it matches the expression OR was put in by hand (`INCLUDE`), and it is NOT in it when it was taken out by hand (`EXCLUDE`),
 * even if its tags say otherwise ("a picture put in or taken out by hand, whatever its tag says"). A taxon term counts everything under it
 * (a group is all its genera and species). A collection is not an access boundary: whoever may see the library sees every picture, in a collection or not.
 */
export const MEDIA_COLLECTION_NAME_MAX = 80;
export const MEDIA_COLLECTION_DESCRIPTION_MAX = 300;

/**
 * Why a value is not a collection's expression, or null when it is one: the shape (`{match, terms}` and nothing else), the match, 1 to
 * `MEDIA_TAG_EXPRESSION_MAX_TERMS` terms, every kind and key ON THE LISTS, none twice. Stricter than the search (which lets a key off its list find nothing):
 * a SAVED expression must mean something, and whatever arrives (a body, a stored JSON column) is only used after this.
 */
export function mediaTagExpressionProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "the expression is an object";
  const { match, terms, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0)
    return `the expression has no field ${Object.keys(rest)[0]!.slice(0, 40)}`;
  if (!(MEDIA_TAG_MATCHES as readonly unknown[]).includes(match))
    return "the expression's match is all or any";
  if (
    !Array.isArray(terms) ||
    terms.length < 1 ||
    terms.length > MEDIA_TAG_EXPRESSION_MAX_TERMS
  )
    return `the expression has 1 to ${MEDIA_TAG_EXPRESSION_MAX_TERMS} terms`;
  const seen = new Set<string>();
  for (const term of terms) {
    if (typeof term !== "object" || term === null || Array.isArray(term))
      return "a term of the expression is {kind, key}";
    const { kind, key, ...extra } = term as Record<string, unknown>;
    if (Object.keys(extra).length > 0)
      return "a term of the expression is {kind, key} and nothing else";
    if (
      typeof kind !== "string" ||
      !(MEDIA_TAG_KINDS as readonly string[]).includes(kind) ||
      typeof key !== "string" ||
      !isMediaTagKey(kind as MediaTagKind, key)
    )
      return "a term of the expression is not on the lists";
    const id = `${kind}:${key}`;
    if (seen.has(id)) return "a term is in the expression twice";
    seen.add(id);
  }
  return null;
}

/**
 * Does ONE picture match the expression, from its tags (the ones that count: a person's, and an AI tag nobody turned down). The meaning the tag search's
 * SQL must agree with, held by a test against the database: a term is met by the picture's tag on its keys (`mediaTagTermKeys`: a taxon and everything
 * under it, another kind its own key); `any` needs one met term, `all` needs every term met.
 */
export function mediaTagExpressionMatches(
  expression: MediaTagExpression,
  tags: readonly MediaTagTerm[],
): boolean {
  const met = (term: MediaTagTerm): boolean => {
    const keys = mediaTagTermKeys(term);
    return tags.some((tag) => tag.kind === term.kind && keys.includes(tag.key));
  };
  return expression.match === "all"
    ? expression.terms.every(met)
    : expression.terms.some(met);
}

/** `INCLUDE`: put in by hand; `EXCLUDE`: taken out by hand. A picture has at most one of the two in one collection. */
export const MEDIA_COLLECTION_MEMBER_MODES = ["INCLUDE", "EXCLUDE"] as const;
export type MediaCollectionMemberMode =
  (typeof MEDIA_COLLECTION_MEMBER_MODES)[number];

/** One collection as the screen reads it. `total` is the exact count of its pictures (the rule, plus the hand-in, minus the hand-out). */
export interface MediaCollectionView {
  id: string;
  name: string;
  description: string | null;
  expression: MediaTagExpression;
  total: number;
  /** How many pictures were put in by hand, and how many taken out by hand: the part of the count that is not the rule's. */
  included: number;
  excluded: number;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MediaCollectionCreateInput {
  name: string;
  description?: string | null;
  expression: MediaTagExpression;
}

export interface MediaCollectionUpdateInput {
  name?: string;
  description?: string | null;
  expression?: MediaTagExpression;
}

/**
 * Where ONE picture stands against one collection, for the open picture:
 *  - `IN_BY_RULE`  it matches the expression and nobody took it out;
 *  - `IN_BY_HAND`  it was put in by hand (it may match the rule too);
 *  - `OUT_BY_HAND` it was taken out by hand (it may match the rule: that is the point);
 *  - `NOT_IN`      it does not match and nobody put it in.
 */
export type MediaAssetCollectionState =
  "IN_BY_RULE" | "IN_BY_HAND" | "OUT_BY_HAND" | "NOT_IN";

export interface MediaAssetCollectionView {
  collectionId: string;
  name: string;
  state: MediaAssetCollectionState;
  /** Does the picture match the collection's expression, whatever the hand lists say: the screen offers "back to the rule" only where it makes a difference. */
  matchesRule: boolean;
  /**
   * How many LIVE share links made from this collection (not revoked, not expired) name this picture. A link is a snapshot, so a picture taken out
   * of the collection afterwards (often so that it is NOT seen) stays on these links until they end: the screen says so where the picture is no
   * longer in the collection. A count only, never an address.
   */
  liveLinks: number;
}
