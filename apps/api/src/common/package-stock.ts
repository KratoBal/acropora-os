import type { Prisma } from "@acropora/database";

import {
  isUnasMasteredVariant,
  type CatalogAuthority,
} from "../products/catalog-authority.js";

/**
 * WHAT SELLING ONE PACKAGE MOVES, IN ONE PLACE (card 1010c2ee; acrobot 79228, 79232 and 79243, 2026-12-23).
 *
 * A package has no stock of its own: its components move. The component's product master does NOT decide whether it moves, only
 * whether a number goes to the old shop (`syncToUnas`): after the catalogue takeover every product is Acropora-mastered.
 *
 * The composition is OS data (card 808dbbbe): `Product.isPackage` and `ProductPackageComponent`, each row naming a variant.
 * Every reader loads the rows with its own variant fields, in `position` order, and asks here what moves.
 *
 * Two different empty answers. UNRESOLVED: a component is inactive or itself a package, or the package has no rows, so
 * nothing may move and the caller says so. RESOLVED with no parts: every component is stock-less, there is simply nothing to move.
 */

/** What the rule needs to know about a component's variant. */
export interface PackageComponentVariant {
  isActive: boolean;
  product: {
    catalogAuthority: CatalogAuthority | null;
    /** `Product.stockTracked`; missing = tracked. */
    stockTracked?: boolean;
    /** `Product.type`; a service moves no stock. */
    type?: string;
    isPackage: boolean;
  };
}

/** A `ProductPackageComponent` row, as a query loads it. */
export interface StoredPackageComponent<T extends PackageComponentVariant> {
  quantity: Prisma.Decimal;
  componentVariant: T;
}

export interface PackagePartStock<T> {
  variant: T;
  quantityPerSale: Prisma.Decimal;
  syncToUnas: boolean;
}

export type PackageStock<T> =
  { kind: "unresolved" } | { kind: "resolved"; parts: PackagePartStock<T>[] };

export function resolvePackageStock<T extends PackageComponentVariant>(
  components: readonly StoredPackageComponent<T>[],
): PackageStock<T> {
  if (components.length === 0) return { kind: "unresolved" };
  const parts: PackagePartStock<T>[] = [];
  for (const { quantity, componentVariant: variant } of components) {
    if (!variant.isActive || variant.product.isPackage)
      return { kind: "unresolved" };
    if (
      variant.product.stockTracked === false ||
      variant.product.type === "SERVICE"
    )
      continue;
    parts.push({
      variant,
      quantityPerSale: quantity,
      syncToUnas: isUnasMasteredVariant(variant),
    });
  }
  return { kind: "resolved", parts };
}
