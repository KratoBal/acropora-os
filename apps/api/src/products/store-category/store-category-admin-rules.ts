import type { StoreCategoryAdminInput } from "@acropora/types";

import { SLUG_ALAK, slugify } from "../slug/slug.js";

/**
 * THE CATEGORY MANAGER'S RULES (card adf9ee85, task os-kategoria-kezelo). PURE FUNCTIONS, so the rule can be measured before the write:
 * a moved category must not end up under itself, a reorder must name every child exactly once, a deletion needs an empty category,
 * and a text field is trimmed with an empty one stored as null.
 */

/** A parent move that would make a category its own ancestor. `parentOf` answers each node's parent (null: a root). */
export function wouldCreateCycle(
  id: string,
  newParentId: string | null,
  parentOf: ReadonlyMap<string, string | null>,
): boolean {
  let at: string | null = newParentId;
  const seen = new Set<string>();
  while (at !== null) {
    if (at === id) return true;
    // a tree read with a cycle already in it stops here instead of looping
    if (seen.has(at)) return true;
    seen.add(at);
    at = parentOf.get(at) ?? null;
  }
  return false;
}

export type ReorderProblem =
  | { kind: "duplicate"; id: string }
  | { kind: "not-a-child"; id: string }
  | { kind: "missing"; ids: string[] };

/** A new sibling order must name every child of the parent exactly once, and nothing else. */
export function reorderProblem(
  orderedIds: readonly string[],
  childIds: readonly string[],
): ReorderProblem | null {
  const children = new Set(childIds);
  const seen = new Set<string>();
  for (const id of orderedIds) {
    if (seen.has(id)) return { kind: "duplicate", id };
    if (!children.has(id)) return { kind: "not-a-child", id };
    seen.add(id);
  }
  const missing = childIds.filter((id) => !seen.has(id));
  return missing.length ? { kind: "missing", ids: missing } : null;
}

/** The sort values of a new order: 10, 20, 30 … so a single later insert does not have to renumber the siblings. */
export function sortOrdersFor(
  orderedIds: readonly string[],
): { id: string; sortOrder: number }[] {
  return orderedIds.map((id, index) => ({ id, sortOrder: (index + 1) * 10 }));
}

/** A deletion needs an empty category: no child and no product (acrobot 71699). Otherwise the answer is the reason. */
export function deleteProblem(category: {
  childCount: number;
  productCount: number;
}): "has-children" | "has-products" | null {
  if (category.childCount > 0) return "has-children";
  if (category.productCount > 0) return "has-products";
  return null;
}

/** A slug the shop takes as a handle: lower-case ASCII words joined by single hyphens. */
export function slugProblem(slug: string): "empty" | "shape" | null {
  if (!slug) return "empty";
  return SLUG_ALAK.test(slug) ? null : "shape";
}

/** The slug of a new category: the given one, or one made from the name. */
export function slugForCreate(name: string, slug: string | undefined): string {
  const given = (slug ?? "").trim();
  return given || slugify(name);
}

const TEXT_FIELDS = [
  "seoTitle",
  "metaDescription",
  "intro",
  "descriptionBottom",
  "imageUrl",
] as const;

/** Text fields trimmed, an empty one as null; the name trimmed. Fields not given stay not given. */
export function normalizeInput(
  input: StoreCategoryAdminInput,
): StoreCategoryAdminInput {
  const out: StoreCategoryAdminInput = { ...input };
  if (typeof out.name === "string") out.name = out.name.trim();
  if (typeof out.slug === "string") out.slug = out.slug.trim();
  for (const key of TEXT_FIELDS) {
    const value = out[key];
    if (typeof value === "string") out[key] = value.trim() || null;
  }
  return out;
}
