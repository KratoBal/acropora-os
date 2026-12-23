import { Prisma } from "@acropora/database";

import {
  resolvePackageStock,
  type PackageComponentVariant,
  type PackagePartStock,
  type StoredPackageComponent,
} from "../../common/package-stock.js";

/**
 * A CSOMAG BOLTI DARABSZÁMA AZ ÖSSZETEVŐKBŐL JÖN (kártya 808dbbbe; acrobot 79785, 2026-12-23).
 *
 * A csomagnak nincs saját fizikai készlete: az eladása az összetevőket mozgatja, tehát a saját készletsora nem követ semmit.
 * A boltba ezért `min(floor(szabad összetevő / darab))` megy, a közös feloldó (`package-stock.ts`) szabályai szerint:
 *   - nem feloldható csomag (nincs megadott összetevő, vagy van köztük inaktív vagy maga is csomag): 0, és a hívó szól róla;
 *   - negatív szabad készletű összetevő: 0;
 *   - ha nincs mit számolni (nem készletkezelt csomag, vagy minden összetevője készlet nélküli): a saját sor marad.
 *
 * A rendelhetőséget (`allow_backorder`) ez nem érinti: az a kategóriából dől el.
 */

interface PackageProductRow {
  id: string;
  stockTracked?: boolean;
  type?: string;
  isPackage: boolean;
  packageComponents: StoredPackageComponent<
    PackageComponentVariant & { id: string }
  >[];
}

interface StockRow {
  variantId: string;
  onHand: Prisma.Decimal;
  reserved: Prisma.Decimal | null;
}

export interface PackageShopStockDatabase {
  product: { findMany(args: unknown): Promise<unknown[]> };
  stockItem: { findMany(args: unknown): Promise<unknown[]> };
}

export type PackageShopStock =
  /** Not a package, or nothing to derive from: the variant's own stock row stands. */
  | { kind: "own" }
  | { kind: "components"; quantity: Prisma.Decimal; unresolved: boolean };

/** How many packages the free component stock makes up (a component is listed once: unique in the table). */
export function packagesFromParts(
  parts: readonly PackagePartStock<{ id: string }>[],
  stockByVariantId: ReadonlyMap<string, StockRow>,
): Prisma.Decimal {
  const possible = parts.map((part) => {
    const row = stockByVariantId.get(part.variant.id);
    const free = row
      ? row.onHand.minus(row.reserved ?? 0)
      : new Prisma.Decimal(0);
    return Prisma.Decimal.max(free, 0).dividedBy(part.quantityPerSale).floor();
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
      isPackage: true,
      packageComponents: {
        orderBy: { position: "asc" },
        select: {
          quantity: true,
          componentVariant: {
            select: {
              id: true,
              isActive: true,
              product: {
                select: {
                  catalogAuthority: true,
                  stockTracked: true,
                  type: true,
                  isPackage: true,
                },
              },
            },
          },
        },
      },
    },
  })) as PackageProductRow[];
  const product = products.find((row) => row.id === productId);
  if (!product?.isPackage) return { kind: "own" };
  if (product.stockTracked === false || product.type === "SERVICE")
    return { kind: "own" };

  const resolved = resolvePackageStock(product.packageComponents);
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
  return `${sku}: csomag, az összetevői nem oldhatók fel (nincs megadva, inaktív vagy maga is csomag), ezért a boltba 0 megy.`;
}
