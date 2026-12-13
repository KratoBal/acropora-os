import { categoryHandle } from "../../integrations/medusa/medusa-category-handle.js";
import {
  categoryTitle,
  utkozoNevek,
} from "../../integrations/medusa/medusa-category-tree.js";
import type {
  StoreCategoryFile,
  StoreCategoryFileCategory,
  StoreCategoryFileMapping,
  StoreCategoryFileProduct,
} from "./store-category-load.js";

/**
 * THE STORE TREE FROM THE UNAS TREE (category manager slice 4, card adf9ee85; Balázs 2026-12-13 20:07 UTC: the shop's category tree is
 * the OS's own, filled once from the UNAS tree with today's handles, then edited in the OS). A PURE BUILDER: it writes no database
 * row, it makes a store-category LOAD FILE, and the existing, tested loader (`store-category-load`) writes it, with its plan mode first.
 *
 * THE SLUG IS TODAY'S SHOP HANDLE: `categoryHandle(categoryTitle(name, parent, name collides))`, the rule the UNAS-tree projection
 * keeps the shop's handles at (measured 2026-12-13 on the test shop: 219/219 handles equal it). So the store tree takes the same
 * `/categories/<handle>` addresses, on the test shop and on the live one alike.
 *
 * INCREMENTAL, SO A SECOND RUN IS SAFE. The loader overwrites a category it finds by slug and sets a listed product's categories to
 * exactly the listed ones, so a full second run would undo what was edited in the OS meanwhile. Only what is NEW goes into the file:
 * a UNAS category without a mapping yet, and a product without a store category yet. On the first run that is everything. A new
 * category whose slug another store category already holds is a CONFLICT: the builder names it and the file is not to be loaded.
 */

export interface UnasCategoryRow {
  id: string;
  name: string;
  parentId: string | null;
}

export interface UnasProductLink {
  productId: string;
  categoryId: string;
  isPrimary: boolean;
  sortOrder: number | null;
}

export interface FromUnasInput {
  /** The whole UNAS tree (`Category`): the names decide the collisions, so every row counts. */
  categories: readonly UnasCategoryRow[];
  /** The products' UNAS categories (`ProductCategory`). */
  links: readonly UnasProductLink[];
  /** One SKU per product (the loader finds a product by SKU). */
  skuByProduct: ReadonlyMap<string, string>;
  /** The existing mappings: UNAS category id → store category slug, or null (deliberately unmapped). */
  mapped: ReadonlyMap<string, string | null>;
  /** Every store category slug that exists today. */
  existingSlugs: ReadonlySet<string>;
  /** The products that already have a store category: they are left alone. */
  productsWithStoreCategory: ReadonlySet<string>;
}

export interface FromUnasReport {
  newCategories: number;
  newProducts: number;
  /** Products with UNAS categories but no SKU: the loader cannot name them. */
  productsWithoutSku: number;
  /** Products whose every UNAS category is deliberately unmapped. */
  productsWithoutStoreCategory: number;
  /**
   * Products that ALREADY have a store category and got a NEW UNAS category (one without a mapping before this run): their store
   * categories do not change, by design (the store tree is the OS's own, Balázs 2026-12-13), so whoever moved them in UNAS sees why
   * the shop did not follow (barracuda 71725).
   */
  keptWithNewUnasCategory: number;
  /**
   * Products whose UNAS primary category is deliberately unmapped: the primary falls to the next one (better than none, a sellable
   * product needs a primary), and the list is for a look before the live run (barracuda 71725).
   */
  primaryShifted: {
    sku: string;
    unasPrimaryId: string;
    storePrimary: string;
  }[];
  /** A new category's slug is already another store category's: the file must not be loaded. */
  conflicts: { unasCategoryId: string; slug: string }[];
  /** A name that makes no slug at all (only punctuation). */
  emptySlugs: string[];
  /** Two new categories that would get the same slug. */
  duplicateSlugs: string[];
}

export function storeTreeFromUnas(input: FromUnasInput): {
  file: StoreCategoryFile;
  report: FromUnasReport;
} {
  const byId = new Map(input.categories.map((c) => [c.id, c]));
  const collides = utkozoNevek(input.categories);
  const slugOf = (c: UnasCategoryRow) =>
    categoryHandle(
      categoryTitle(
        c.name,
        c.parentId ? (byId.get(c.parentId)?.name ?? null) : null,
        collides.has(c.name),
      ),
    );

  // parents before children: the loader resolves a new parent by its slug, so it must already be planned
  const depth = (c: UnasCategoryRow): number => {
    let d = 0;
    for (
      let p = c.parentId, seen = 0;
      p && seen < 50;
      p = byId.get(p)?.parentId ?? null, seen++
    )
      d++;
    return d;
  };
  const fresh = input.categories
    .filter((c) => !input.mapped.has(c.id))
    .sort(
      (a, b) =>
        depth(a) - depth(b) ||
        a.name.localeCompare(b.name, "hu") ||
        a.id.localeCompare(b.id),
    );

  const report: FromUnasReport = {
    newCategories: 0,
    newProducts: 0,
    productsWithoutSku: 0,
    productsWithoutStoreCategory: 0,
    keptWithNewUnasCategory: 0,
    primaryShifted: [],
    conflicts: [],
    emptySlugs: [],
    duplicateSlugs: [],
  };
  const newSlug = new Map<string, string>();
  const used = new Map<string, number>();
  for (const c of fresh) {
    const slug = slugOf(c);
    if (!slug) {
      report.emptySlugs.push(c.name);
      continue;
    }
    if (input.existingSlugs.has(slug))
      report.conflicts.push({ unasCategoryId: c.id, slug });
    used.set(slug, (used.get(slug) ?? 0) + 1);
    newSlug.set(c.id, slug);
  }
  for (const [slug, n] of used) if (n > 1) report.duplicateSlugs.push(slug);

  // the store slug of a UNAS category: a new one's, or its existing mapping (null: deliberately unmapped)
  const storeSlug = (unasId: string): string | null =>
    newSlug.get(unasId) ?? input.mapped.get(unasId) ?? null;

  const categories: StoreCategoryFileCategory[] = [];
  const unasMappings: StoreCategoryFileMapping[] = [];
  for (const c of fresh) {
    const slug = newSlug.get(c.id);
    if (!slug) continue;
    categories.push({
      slug,
      name: c.name,
      parent: c.parentId ? storeSlug(c.parentId) : null,
    });
    unasMappings.push({ unasCategoryId: c.id, storeCategory: slug });
  }
  report.newCategories = categories.length;

  const freshIds = new Set(fresh.map((c) => c.id));
  const keptWithNew = new Set<string>();
  const linksByProduct = new Map<string, UnasProductLink[]>();
  for (const link of input.links) {
    if (input.productsWithStoreCategory.has(link.productId)) {
      if (freshIds.has(link.categoryId)) keptWithNew.add(link.productId);
      continue;
    }
    const list = linksByProduct.get(link.productId) ?? [];
    list.push(link);
    linksByProduct.set(link.productId, list);
  }
  const products: StoreCategoryFileProduct[] = [];
  for (const [productId, list] of [...linksByProduct].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const sku = input.skuByProduct.get(productId);
    if (!sku) {
      report.productsWithoutSku += 1;
      continue;
    }
    // the primary first, then the UNAS order, then the category id: a stable order the loader turns into `sortOrder`
    const ordered = [...list].sort(
      (a, b) =>
        Number(b.isPrimary) - Number(a.isPrimary) ||
        (a.sortOrder ?? Number.MAX_SAFE_INTEGER) -
          (b.sortOrder ?? Number.MAX_SAFE_INTEGER) ||
        a.categoryId.localeCompare(b.categoryId),
    );
    const slugs = [
      ...new Set(
        ordered
          .map((l) => storeSlug(l.categoryId))
          .filter((s): s is string => s !== null),
      ),
    ];
    if (slugs.length === 0) {
      report.productsWithoutStoreCategory += 1;
      continue;
    }
    const unasPrimary = ordered.find((l) => l.isPrimary);
    if (unasPrimary && storeSlug(unasPrimary.categoryId) === null)
      report.primaryShifted.push({
        sku,
        unasPrimaryId: unasPrimary.categoryId,
        storePrimary: slugs[0]!,
      });
    products.push({ sku, categories: slugs, primary: slugs[0]! });
  }
  report.newProducts = products.length;
  report.keptWithNewUnasCategory = keptWithNew.size;

  return { file: { categories, products, unasMappings }, report };
}

/** Can the file be loaded: nothing that would overwrite or collide. */
export function fromUnasBlocked(report: FromUnasReport): boolean {
  return report.conflicts.length > 0 || report.duplicateSlugs.length > 0;
}
