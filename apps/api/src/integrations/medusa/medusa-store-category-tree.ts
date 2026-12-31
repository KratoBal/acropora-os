import {
  categoryRowsFromOurTree,
  type CategoryMapping,
  type CategoryMappingConflict,
} from "./medusa-category-tree.js";

/**
 * THE ACROPORA TREE TO MEDUSA (SEO P0 PR 10b, part B). Pure: state in, plan
 * out. The UNAS tree keeps its own planner (`medusa-category-tree.ts`); this
 * one differs where the plan says so:
 *
 *   handle       = the slug, as stored (ASCII, one segment, unique in our
 *                  table), not derived from the name
 *   name         = the name, no parent suffix: the slug already tells the
 *                  same-named categories apart
 *   description  = the intro ("" when unset: Medusa takes no null here)
 *   metadata     = seo_title and seo_description ("" when unset)
 *
 * Source of the field shapes: @medusajs/medusa 2.20.1,
 * dist/api/admin/product-categories/validators.js, CreateProductCategory and
 * UpdateProductCategory (`description: z.string().optional()`,
 * `metadata: z.record(z.string(), z.unknown()).nullish()`).
 */

/** One row of `StoreCategory`, as the loader reads it. */
export interface StoreCategoryNode {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  seoTitle: string | null;
  metaDescription: string | null;
  intro: string | null;
  isActive: boolean;
  /** The category manager's fields (card adf9ee85): the order among siblings, the image, the text below the list and the two flags. */
  sortOrder: number;
  imageUrl: string | null;
  descriptionBottom: string | null;
  showInMenu: boolean;
  showOnHomepage: boolean;
}

export const STORE_CATEGORY_METADATA_KEYS = [
  "seo_title",
  "seo_description",
  "image_url",
  "description_bottom",
] as const;

/**
 * THE TWO FLAGS (category manager, card adf9ee85; the keys agreed with the storefront, murena): `show_in_menu` filters the header
 * menu, `homepage_side` puts the category in the homepage's left column. Booleans, not "true" strings: a text compared to `true`
 * would read as a change on every run.
 */
export const STORE_CATEGORY_METADATA_FLAGS = [
  "show_in_menu",
  "homepage_side",
] as const;

export type StoreCategoryMetadata = Record<
  (typeof STORE_CATEGORY_METADATA_KEYS)[number],
  string
> &
  Record<(typeof STORE_CATEGORY_METADATA_FLAGS)[number], boolean>;

/** What one of our categories should look like in Medusa. */
export interface StoreCategoryTarget {
  ourId: string;
  parentOurId: string | null;
  name: string;
  handle: string;
  isActive: boolean;
  description: string;
  metadata: StoreCategoryMetadata;
  /** The position among its siblings in OUR tree, from 0 (sortOrder, then name, then id: the manager's order). */
  rank: number;
}

/** A Medusa category as the plan needs it. */
export interface ExistingStoreCategory {
  id: string;
  externalId: string | null;
  handle: string;
  name: string;
  parentId: string | null;
  isActive: boolean;
  description: string | null;
  metadata: Record<string, unknown> | null;
  rank?: number | null;
}

export interface StoreCategoryUpdate {
  ourId: string;
  medusaId: string;
  /**
   * The parent, as OUR id. Its Medusa id is resolved by the run, after the
   * creates: a category moved under a parent created in the same run only has
   * a parent to point at by then.
   */
  parentOurId: string | null;
  /** The fields that differ, for the report: name, handle, parent, is_active, description, metadata. */
  changed: string[];
  patch: {
    name: string;
    handle: string;
    is_active: boolean;
    description: string;
    metadata: StoreCategoryMetadata;
  };
}

/** A handle we need is held by a Medusa category that is not ours. */
export interface StoreCategoryHandleTaken {
  ourId: string;
  handle: string;
  heldBy: string;
}

/**
 * AN ORPHAN OF AN EARLIER TREE OF OURS, TAKEN OVER BY HANDLE (card adf9ee85, measured on the test shop 2026-12-14): the test OS's
 * store tree was rebuilt (new ids, 2026-12-13 22:35 UTC), and all 219 shop categories still carried the old ids as their
 * `external_id`. Every target found its handle "taken" and the projection wrote nothing.
 *
 * THE PROOF IS OUR LINK ROW, NOT THE ID IT CARRIES (barracuda, #3486 review): a holder is ours to take over only when one of OUR
 * link rows (`MEDUSA/StoreCategory`) names it and that row names a row of ours that is gone (no longer in today's tree), or already
 * names this target (a take-over whose shop write failed last time). A foreign `external_id` with no link row of ours (a UNAS-tree
 * projection, an import, a hand-made category) stays a taken handle for a person, as an empty one does. The run moves the link row
 * under the tree lock FIRST and writes our id into the shop category only after that; the category is updated in the same run.
 */
export interface StoreCategoryAdopt {
  ourId: string;
  medusaId: string;
  /** The earlier id the shop category carried, for the report. */
  previousExternalId: string | null;
}

export interface StoreCategoryImportPlan {
  create: StoreCategoryTarget[];
  skip: string[];
  mapOnly: CategoryMapping[];
  adopt: StoreCategoryAdopt[];
  staleMapping: string[];
  conflict: CategoryMappingConflict[];
  handleTaken: StoreCategoryHandleTaken[];
  update: StoreCategoryUpdate[];
}

/**
 * THE WHOLE TREE GOES OUT, INACTIVE ONES TOO, AS INACTIVE. A product may sit
 * in an inactive category; if that category had no Medusa twin, the product's
 * list would be incomplete on every run and its categories would never go out
 * (barracuda, #1675 review). So Medusa mirrors the tree, and `is_active` is the
 * EFFECTIVE state: a category under an inactive ancestor is inactive too, as a
 * shop page under a hidden parent should be.
 */
export function storeCategoryTargets(
  nodes: readonly StoreCategoryNode[],
): StoreCategoryTarget[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const effectivelyActive = (node: StoreCategoryNode): boolean => {
    const seen = new Set<string>();
    let current: StoreCategoryNode | undefined = node;
    while (current) {
      if (!current.isActive) return false;
      if (seen.has(current.id)) return true; // a cycle: the tree walk names it
      seen.add(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return true;
  };

  // the manager's sibling order (sortOrder, then name, then id); the tree walk keeps the input order among siblings, so the
  // targets, and the creates with them, come parent-first and each sibling group in rank order
  const sorted = [...nodes].sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const rank = new Map<string, number>();
  const seenUnder = new Map<string | null, number>();
  for (const node of sorted) {
    const n = seenUnder.get(node.parentId) ?? 0;
    rank.set(node.id, n);
    seenUnder.set(node.parentId, n + 1);
  }

  // parent-first order, and the same cycle and orphan checks as the UNAS tree
  const ordered = categoryRowsFromOurTree(
    sorted.map((node) => ({
      id: node.id,
      parentId: node.parentId,
      name: node.name,
    })),
  );
  return ordered.map((row) => {
    const node = byId.get(row.ourId)!;
    return {
      ourId: node.id,
      parentOurId: node.parentId,
      name: node.name,
      handle: node.slug,
      isActive: effectivelyActive(node),
      description: node.intro ?? "",
      metadata: {
        seo_title: node.seoTitle ?? "",
        seo_description: node.metaDescription ?? "",
        image_url: node.imageUrl ?? "",
        description_bottom: node.descriptionBottom ?? "",
        show_in_menu: node.showInMenu,
        homepage_side: node.showOnHomepage,
      },
      rank: rank.get(node.id)!,
    };
  });
}

/** The stored metadata as far as we own it: a missing or other-typed flag reads as `null`, which differs from both values. */
function storedMetadata(
  metadata: Record<string, unknown> | null,
): Record<string, string | boolean | null> {
  const stored: Record<string, string | boolean | null> = {};
  for (const key of STORE_CATEGORY_METADATA_KEYS) {
    const value = metadata?.[key];
    stored[key] = typeof value === "string" ? value : "";
  }
  for (const key of STORE_CATEGORY_METADATA_FLAGS) {
    const value = metadata?.[key];
    stored[key] = typeof value === "boolean" ? value : null;
  }
  return stored;
}

/**
 * THE SAME FOUR-WAY SPLIT AS THE UNAS TREE (skip, link only, stale link,
 * conflict, create), plus two things that tree does not need:
 *
 * 1. A TAKEN HANDLE. The stage shop holds 219 imported categories with their
 *    own handles, and Medusa's handle is unique. Creating ours on a taken
 *    handle would fail mid-run; moving ours onto one would fail the same way.
 *    Both are planned as `handleTaken` and left for a person: whose page that
 *    address should be is not a rule this code can make.
 * 2. THE CONTENT FIELDS. The active flag, the description and the two SEO keys
 *    are compared too, and an update carries every field, so one patch shape
 *    covers every case.
 */
export function planStoreCategoryImport(
  targets: readonly StoreCategoryTarget[],
  existing: readonly ExistingStoreCategory[],
  mappings: readonly CategoryMapping[] = [],
): StoreCategoryImportPlan {
  const carrying = new Map<string, ExistingStoreCategory>();
  for (const cat of existing)
    if (cat.externalId) carrying.set(cat.externalId, cat);
  const byId = new Map(existing.map((cat) => [cat.id, cat]));
  const handleHolder = new Map(existing.map((cat) => [cat.handle, cat.id]));
  const ours = new Map(mappings.map((m) => [m.ourId, m.medusaId]));
  const targetIds = new Set(targets.map((t) => t.ourId));
  // a shop category ANOTHER of today's rows is linked to is not an orphan, whatever id it carries
  const linkedToOther = (medusaId: string, ourId: string) =>
    mappings.some(
      (m) =>
        m.medusaId === medusaId && m.ourId !== ourId && targetIds.has(m.ourId),
    );

  const plan: StoreCategoryImportPlan = {
    create: [],
    skip: [],
    mapOnly: [],
    adopt: [],
    staleMapping: [],
    conflict: [],
    handleTaken: [],
    update: [],
  };

  const takenFrom = (target: StoreCategoryTarget, self: string | null) => {
    const holder = handleHolder.get(target.handle);
    return holder && holder !== self ? holder : null;
  };

  const compare = (target: StoreCategoryTarget, medusaId: string) => {
    const stored = byId.get(medusaId);
    if (!stored) return;
    const metadata = storedMetadata(stored.metadata);
    // A MOVE IN OUR TREE (barracuda, #1677 review): the loader rewrites
    // `parentId`, and without this the shop would keep the old chain while
    // every other field reads "unchanged". A parent not yet in Medusa can not
    // be the stored one, so it counts as a change too.
    const parentInMedusa = target.parentOurId
      ? (carrying.get(target.parentOurId)?.id ?? null)
      : null;
    const parentMoved = target.parentOurId
      ? parentInMedusa === null || stored.parentId !== parentInMedusa
      : stored.parentId !== null;
    const changed = [
      stored.name !== target.name ? "name" : null,
      stored.handle !== target.handle ? "handle" : null,
      parentMoved ? "parent" : null,
      stored.isActive !== target.isActive ? "is_active" : null,
      (stored.description ?? "") !== target.description ? "description" : null,
      [...STORE_CATEGORY_METADATA_KEYS, ...STORE_CATEGORY_METADATA_FLAGS].some(
        (key) => metadata[key] !== target.metadata[key],
      )
        ? "metadata"
        : null,
    ].filter((field): field is string => field !== null);
    if (changed.length === 0) return;
    if (changed.includes("handle")) {
      const holder = takenFrom(target, medusaId);
      if (holder) {
        plan.handleTaken.push({
          ourId: target.ourId,
          handle: target.handle,
          heldBy: holder,
        });
        return;
      }
    }
    plan.update.push({
      ourId: target.ourId,
      medusaId,
      parentOurId: target.parentOurId,
      changed,
      patch: {
        name: target.name,
        handle: target.handle,
        is_active: target.isActive,
        description: target.description,
        metadata: target.metadata,
      },
    });
  };

  for (const target of targets) {
    const inMedusa = carrying.get(target.ourId)?.id ?? null;
    const ourLink = ours.get(target.ourId) ?? null;

    if (inMedusa && ourLink) {
      if (ourLink === inMedusa) {
        plan.skip.push(target.ourId);
        compare(target, inMedusa);
      } else
        plan.conflict.push({
          ourId: target.ourId,
          mappedMedusaId: ourLink,
          medusaIdCarryingOurId: inMedusa,
        });
      continue;
    }

    if (inMedusa) {
      plan.mapOnly.push({ ourId: target.ourId, medusaId: inMedusa });
      compare(target, inMedusa);
      continue;
    }

    const holder = takenFrom(target, null);
    const held = holder ? byId.get(holder) : undefined;
    const ourOrphanLink = holder
      ? mappings.find(
          (m) =>
            m.medusaId === holder &&
            (m.ourId === target.ourId || !targetIds.has(m.ourId)),
        )
      : undefined;
    if (
      holder &&
      ourOrphanLink &&
      !targetIds.has(held?.externalId ?? "") &&
      !linkedToOther(holder, target.ourId) &&
      (!ourLink || ourLink === holder)
    ) {
      plan.adopt.push({
        ourId: target.ourId,
        medusaId: holder,
        previousExternalId: held?.externalId ?? null,
      });
      compare(target, holder);
      continue;
    }
    if (holder) {
      plan.handleTaken.push({
        ourId: target.ourId,
        handle: target.handle,
        heldBy: holder,
      });
      continue;
    }
    if (ourLink) plan.staleMapping.push(target.ourId);
    plan.create.push(target);
  }
  return plan;
}

export interface StoreCategoryRankFix {
  medusaId: string;
  rank: number;
}

/**
 * THE ORDER PASS (category manager, card adf9ee85), on the categories as Medusa holds them AFTER the creates and the updates.
 *
 * Medusa keeps a sibling group's ranks contiguous from 0 and shifts the others on every move (2.20.1 `product-category.ts`), so
 * the comparison is a position, per group, as Medusa groups them (by the stored parent: a category whose move was blocked is
 * ordered where it stands). Our categories go first, in our order; a sibling that is not ours (another tree's, one made by
 * hand) keeps its relative order after them. A group already in order gets no write; one out of order gets a rank for EVERY one
 * of ours in it, first to last, because each move shifts the ones after it: moving the j-th to rank j leaves 0..j-1 in place.
 */
export function storeCategoryRankFixes(
  targets: readonly StoreCategoryTarget[],
  after: readonly ExistingStoreCategory[],
): StoreCategoryRankFix[] {
  const ourRank = new Map(targets.map((t) => [t.ourId, t.rank]));
  const groups = new Map<string | null, ExistingStoreCategory[]>();
  for (const cat of after) {
    if (!cat.externalId || !ourRank.has(cat.externalId)) continue;
    const group = groups.get(cat.parentId) ?? [];
    group.push(cat);
    groups.set(cat.parentId, group);
  }
  const fixes: StoreCategoryRankFix[] = [];
  for (const group of groups.values()) {
    const wanted = [...group].sort(
      (a, b) => ourRank.get(a.externalId!)! - ourRank.get(b.externalId!)!,
    );
    if (wanted.every((cat, j) => cat.rank === j)) continue;
    wanted.forEach((cat, j) => fixes.push({ medusaId: cat.id, rank: j }));
  }
  return fixes;
}
