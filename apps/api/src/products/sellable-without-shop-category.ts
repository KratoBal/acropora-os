/**
 * THE SELLABLE PRODUCT THAT REACHES THE SHOP WITHOUT A CATEGORY (card b926aeaa). The projection neither stops nor reports
 * it: it simply sends no `categories` field, so the product is published and stands in no category page. This is the one
 * rule that names it for the product list.
 *
 * NO SECOND RULE: "sellable" is the projection's `decidePublication`, and "which categories go out" is its
 * `planProductCategories` (the Acropora tree for a product with any row there, the UNAS tree for every other one).
 * Activity on the Acropora tree is the effective one (`effectivelyActiveCategory`): the shop hides a category under an
 * inactive parent too.
 *
 * NOT THE SAME CASE: a category the product HAS but the tree projection has not created in the shop yet. That is a gap of
 * the tree, not of the product (the projection reports it, and the tree command fills it), and an environment with no shop
 * links at all would list every product. So the Medusa links are not read here.
 */
import { planProductCategories } from "../integrations/medusa/medusa-category.policy.js";
import { decidePublication } from "../integrations/medusa/medusa-publication.policy.js";
import {
  effectivelyActiveCategory,
  type StoreCategoryActivityNode,
} from "./store-category/store-category-admin-rules.js";

export interface ShopCategoryCandidate {
  catalogAuthority: string | null;
  isActive: boolean;
  webshopSellable: boolean;
  webshopHiddenByOs: boolean;
  webshopExcluded: boolean;
  variants: readonly { sku: string; isActive: boolean }[];
  storeCategories: readonly { storeCategoryId: string }[];
  /** The UNAS-tree categories (`ProductCategory`). */
  categories: readonly { categoryId: string }[];
}

export function isSellableWithoutShopCategory(
  product: ShopCategoryCandidate,
  storeTree: ReadonlyMap<string, StoreCategoryActivityNode>,
): boolean {
  // the projection skips an excluded product before it asks the publication rule
  if (product.webshopExcluded) return false;
  const publication = decidePublication({
    catalogAuthority: product.catalogAuthority,
    isActive: product.isActive,
    webshopSellable: product.webshopSellable,
    hiddenByOs: product.webshopHiddenByOs,
    activeVariantCount: product.variants.filter((variant) => variant.isActive)
      .length,
    variantSkus: product.variants.map((variant) => variant.sku),
  });
  if (!publication.sellable) return false;
  const plan = planProductCategories(
    // the order of the rows does not matter here, only which ones there are
    product.storeCategories.map((row) => ({
      storeCategoryId: row.storeCategoryId,
      isPrimary: false,
      sortOrder: null,
    })),
    product.categories.map((row) => row.categoryId),
  );
  return plan.source === "STORE"
    ? !plan.osCategoryIds.some((id) => effectivelyActiveCategory(id, storeTree))
    : plan.osCategoryIds.length === 0;
}
