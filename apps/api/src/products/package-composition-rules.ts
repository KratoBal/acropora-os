/**
 * WHAT MAY BE SAVED AS A PACKAGE'S COMPOSITION (card 808dbbbe). A pure rule: the repository hands it the facts, it says
 * whether the list may be stored, and if not, why, in the sentence the page shows.
 *
 * One level only: the reader (`resolvePackageStock`) treats a package inside a package as unresolvable, the shop metadata is
 * one level deep, and none of the packages in use is nested. A product with stock or a reservation of its own cannot become
 * a package: a package has no stock, so what stands there would disappear from the lists and never move again.
 */
export interface PackageCompositionFacts {
  productId: string;
  isPackage: boolean;
  /** a stock row of the product where the stock or the reservation is not zero */
  hasNonZeroStock: boolean;
  /** how many packages use a variant of this product */
  usedInPackages: number;
  /** the requested variants that exist */
  components: Array<{
    variantId: string;
    productId: string;
    sku: string;
    isActive: boolean;
    productIsPackage: boolean;
  }>;
}

export type PackageRuleCode =
  | "COMPONENT_NOT_FOUND"
  | "SELF"
  | "NESTED"
  | "COMPONENT_INACTIVE"
  | "USED_AS_COMPONENT"
  | "HAS_STOCK";

export type PackageRuleVerdict =
  | { allowed: true }
  | { allowed: false; code: PackageRuleCode; message: string };

const deny = (code: PackageRuleCode, message: string): PackageRuleVerdict => ({
  allowed: false,
  code,
  message,
});

/** The verdict on a non-empty list; an empty one (no package any more) is always allowed. */
export function packageCompositionVerdict(
  facts: PackageCompositionFacts,
  requestedVariantIds: readonly string[],
): PackageRuleVerdict {
  if (requestedVariantIds.length === 0) return { allowed: true };
  if (facts.usedInPackages > 0)
    return deny(
      "USED_AS_COMPONENT",
      "Ez a termék egy másik csomag összetevője, ezért nem lehet maga is csomag.",
    );
  if (!facts.isPackage && facts.hasNonZeroStock)
    return deny(
      "HAS_STOCK",
      "A terméknek van saját készlete vagy foglalása. A csomagnak nincs önálló készlete: előbb nullázd le leltárral.",
    );
  const found = new Map(facts.components.map((row) => [row.variantId, row]));
  for (const variantId of requestedVariantIds) {
    const component = found.get(variantId);
    if (!component)
      return deny(
        "COMPONENT_NOT_FOUND",
        "Az egyik összetevő már nem található. Töltsd újra a lapot.",
      );
    if (component.productId === facts.productId)
      return deny("SELF", "A csomag nem lehet a saját összetevője.");
    if (component.productIsPackage)
      return deny(
        "NESTED",
        `A(z) ${component.sku} maga is csomag, ezért nem lehet összetevő.`,
      );
    if (!component.isActive)
      return deny(
        "COMPONENT_INACTIVE",
        `A(z) ${component.sku} inaktív, ezért nem lehet összetevő.`,
      );
  }
  return { allowed: true };
}
