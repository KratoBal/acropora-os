import { Prisma } from "@acropora/database";

import {
  resolvePackageStock,
  withPackageFacts,
  type PackagePartStock,
} from "../../common/package-stock.js";
import { parseUnasPackageComponents } from "../../common/unas-package-product.util.js";
import type { CatalogAuthority } from "../../products/catalog-authority.js";

/**
 * A CSOMAG BOLTI DARABSZÁMA AZ ÖSSZETEVŐKBŐL JÖN (kártya 808dbbbe; acrobot 79785, 2026-12-23).
 *
 * A csomagnak nincs saját fizikai készlete: az eladása az összetevőket mozgatja, tehát a saját készletsora nem követ semmit.
 * A boltba ezért `min(floor(szabad összetevő / darab))` megy, a közös feloldó (`package-stock.ts`) szabályai szerint:
 *   - nem feloldható csomag (hiányzó, inaktív vagy maga is csomag összetevő): 0, és a hívó szól róla;
 *   - negatív szabad készletű összetevő: 0;
 *   - ha nincs mit számolni (nem készletkezelt csomag, vagy minden összetevője készlet nélküli): a saját sor marad.
 *
 * A rendelhetőséget (`allow_backorder`) ez nem érinti: az a kategóriából dől el.
 */

interface PackageProductRow {
  id: string;
  stockTracked?: boolean;
  type?: string;
  unasSnapshot?: {
    isPackageProduct: boolean;
    packageComponents: Prisma.JsonValue;
  } | null;
}

interface ComponentVariantRow {
  id: string;
  sku: string;
  product: {
    catalogAuthority: CatalogAuthority | null;
    stockTracked?: boolean;
    type?: string;
    unasSnapshot?: { isPackageProduct: boolean } | null;
  };
}

interface StockRow {
  variantId: string;
  onHand: Prisma.Decimal;
  reserved: Prisma.Decimal | null;
}

export interface PackageShopStockDatabase {
  product: { findMany(args: unknown): Promise<unknown[]> };
  productVariant: { findMany(args: unknown): Promise<unknown[]> };
  stockItem: { findMany(args: unknown): Promise<unknown[]> };
}

export type PackageShopStock =
  /** Not a package, or nothing to derive from: the variant's own stock row stands. */
  | { kind: "own" }
  | { kind: "components"; quantity: Prisma.Decimal; unresolved: boolean };

/** How many packages the free component stock makes up. A component named twice is needed twice. */
export function packagesFromParts(
  parts: readonly PackagePartStock<{ id: string }>[],
  stockByVariantId: ReadonlyMap<string, StockRow>,
): Prisma.Decimal {
  const needed = new Map<string, Prisma.Decimal>();
  for (const part of parts)
    needed.set(
      part.variant.id,
      (needed.get(part.variant.id) ?? new Prisma.Decimal(0)).plus(
        part.quantityPerSale,
      ),
    );
  const possible = [...needed].map(([variantId, quantity]) => {
    const row = stockByVariantId.get(variantId);
    const free = row
      ? row.onHand.minus(row.reserved ?? 0)
      : new Prisma.Decimal(0);
    return Prisma.Decimal.max(free, 0).dividedBy(quantity).floor();
  });
  return Prisma.Decimal.min(...possible);
}

export async function packageShopStock(
  database: PackageShopStockDatabase,
  productId: string,
  warehouseId: string,
): Promise<PackageShopStock> {
  const products = (await database.product.findMany({
    where: { id: { in: [productId] } },
    select: {
      id: true,
      stockTracked: true,
      type: true,
      unasSnapshot: {
        select: { isPackageProduct: true, packageComponents: true },
      },
    },
  })) as PackageProductRow[];
  const product = products.find((row) => row.id === productId);
  if (!product?.unasSnapshot?.isPackageProduct) return { kind: "own" };
  if (product.stockTracked === false || product.type === "SERVICE")
    return { kind: "own" };

  const skus = parseUnasPackageComponents(
    product.unasSnapshot.packageComponents,
  ).map((component) => component.sku);
  const variants = skus.length
    ? ((await database.productVariant.findMany({
        where: { sku: { in: skus }, isActive: true },
        select: {
          id: true,
          sku: true,
          product: {
            select: {
              catalogAuthority: true,
              stockTracked: true,
              type: true,
              unasSnapshot: { select: { isPackageProduct: true } },
            },
          },
        },
      })) as ComponentVariantRow[])
    : [];
  const resolved = resolvePackageStock(
    product.unasSnapshot.packageComponents,
    new Map(variants.map((row) => [row.sku, withPackageFacts(row)])),
  );
  if (resolved.kind === "unresolved")
    return {
      kind: "components",
      quantity: new Prisma.Decimal(0),
      unresolved: true,
    };
  if (!resolved.parts.length) return { kind: "own" };

  const stock = (await database.stockItem.findMany({
    where: {
      warehouseId,
      locationId: null,
      lotId: null,
      variantId: { in: resolved.parts.map((part) => part.variant.id) },
    },
    select: { variantId: true, onHand: true, reserved: true },
  })) as StockRow[];
  return {
    kind: "components",
    quantity: packagesFromParts(
      resolved.parts,
      new Map(stock.map((row) => [row.variantId, row])),
    ),
    unresolved: false,
  };
}

export function describeUnresolvedPackage(sku: string): string {
  return `${sku}: csomag, az összetevői nem oldhatók fel (hiányzó, inaktív vagy maga is csomag), ezért a boltba 0 megy.`;
}
