import type { Prisma } from "@acropora/database";

import {
  isUnasMasteredVariant,
  type CatalogAuthority,
} from "../products/catalog-authority.js";
import { parseUnasPackageComponents } from "./unas-package-product.util.js";

/**
 * WHAT SELLING ONE PACKAGE MOVES, IN ONE PLACE (card 1010c2ee; acrobot 79228, 79232 and 79243, 2026-12-23).
 *
 * A package has no stock of its own: its components move. The component's product master does NOT decide whether it moves, only
 * whether a number goes to the old shop (`syncToUnas`): after the catalogue takeover every product is Acropora-mastered.
 *
 * Two different empty answers. UNRESOLVED: a component is missing, inactive or itself a package (or the package names none), so
 * nothing may move and the caller says so. RESOLVED with no parts: every component is stock-less, there is simply nothing to move.
 */

/** What the rule needs to know about a component's variant. The caller passes ACTIVE variants only. */
export interface PackageComponentFacts {
  catalogAuthority: CatalogAuthority | null | undefined;
  isPackageProduct: boolean;
  /** `Product.stockTracked`; missing = tracked. */
  stockTracked?: boolean;
  /** `Product.type`; a service moves no stock. */
  type?: string;
}

export interface PackagePartStock<T> {
  variant: T;
  quantityPerSale: Prisma.Decimal;
  syncToUnas: boolean;
}

export type PackageStock<T> =
  { kind: "unresolved" } | { kind: "resolved"; parts: PackagePartStock<T>[] };

export function resolvePackageStock<T extends PackageComponentFacts>(
  packageComponents: Prisma.JsonValue | null | undefined,
  activeBySku: ReadonlyMap<string, T>,
): PackageStock<T> {
  const components = parseUnasPackageComponents(packageComponents);
  if (components.length === 0) return { kind: "unresolved" };
  const parts: PackagePartStock<T>[] = [];
  for (const component of components) {
    const variant = activeBySku.get(component.sku);
    if (!variant || variant.isPackageProduct) return { kind: "unresolved" };
    if (variant.stockTracked === false || variant.type === "SERVICE") continue;
    parts.push({
      variant,
      quantityPerSale: component.qty,
      syncToUnas: isUnasMasteredVariant({
        product: { catalogAuthority: variant.catalogAuthority },
      }),
    });
  }
  return { kind: "resolved", parts };
}

/** A component row as the queries load it (variant with its product), in the rule's flat shape. */
export function withPackageFacts<
  T extends {
    product: {
      catalogAuthority: CatalogAuthority | null;
      stockTracked?: boolean;
      type?: string;
      unasSnapshot?: { isPackageProduct: boolean } | null;
    };
  },
>(row: T): T & PackageComponentFacts {
  return {
    ...row,
    catalogAuthority: row.product.catalogAuthority,
    isPackageProduct: row.product.unasSnapshot?.isPackageProduct ?? false,
    stockTracked: row.product.stockTracked,
    type: row.product.type,
  };
}
