import { Prisma } from "@acropora/database";

import { parseUnasPackageComponents } from "../../common/unas-package-product.util.js";

/**
 * THE STORED COMPOSITION OF A UNAS-MASTERED PACKAGE FOLLOWS THE MIRROR (card 808dbbbe). The owner decides, as for every
 * other field: an Acropora-mastered product's composition is the OS's own and this never touches it.
 *
 * AFTER THE WHOLE BATCH, over every UNAS-mastered package and not only the written ones: a component can arrive after its
 * package, and an unchanged package is not rewritten by the run.
 *
 * ALL OR NOTHING per package: one SKU that names no variant leaves the package without rows, so nothing of it moves. A
 * partial list would deduct only part of the package.
 */

export interface PackageRowPlan {
  componentVariantId: string;
  quantity: Prisma.Decimal;
  position: number;
}

/** The rows the mirror's list stands for. A variant listed twice is one row with the sum, as the backfill did it. */
export function plannedPackageRows(
  listed: Prisma.JsonValue | null | undefined,
  variantIdBySku: ReadonlyMap<string, string>,
): PackageRowPlan[] {
  const rows = new Map<string, PackageRowPlan>();
  for (const [index, component] of parseUnasPackageComponents(
    listed,
  ).entries()) {
    const componentVariantId = variantIdBySku.get(component.sku);
    if (!componentVariantId) return [];
    const known = rows.get(componentVariantId);
    if (known) known.quantity = known.quantity.plus(component.qty);
    else
      rows.set(componentVariantId, {
        componentVariantId,
        quantity: component.qty,
        position: index + 1,
      });
  }
  return [...rows.values()];
}

/** The same components, quantities and order. The position numbers themselves do not matter. */
export function samePackageRows(
  stored: readonly PackageRowPlan[],
  planned: readonly PackageRowPlan[],
): boolean {
  if (stored.length !== planned.length) return false;
  const ordered = [...stored].sort((a, b) => a.position - b.position);
  return ordered.every(
    (row, index) =>
      row.componentVariantId === planned[index]!.componentVariantId &&
      row.quantity.equals(planned[index]!.quantity),
  );
}

export async function syncUnasPackageComposition(
  transaction: Prisma.TransactionClient,
): Promise<void> {
  const products = await transaction.product.findMany({
    where: {
      origin: "UNAS",
      catalogAuthority: "UNAS",
      OR: [{ isPackage: true }, { unasSnapshot: { isPackageProduct: true } }],
    },
    select: {
      id: true,
      isPackage: true,
      unasSnapshot: {
        select: { isPackageProduct: true, packageComponents: true },
      },
      packageComponents: {
        select: { componentVariantId: true, quantity: true, position: true },
      },
    },
  });
  const skus = products.flatMap((product) =>
    parseUnasPackageComponents(product.unasSnapshot?.packageComponents).map(
      (component) => component.sku,
    ),
  );
  const variants = skus.length
    ? await transaction.productVariant.findMany({
        where: { sku: { in: [...new Set(skus)] } },
        select: { id: true, sku: true },
      })
    : [];
  const variantIdBySku = new Map(variants.map((row) => [row.sku, row.id]));

  for (const product of products) {
    const isPackage = product.unasSnapshot?.isPackageProduct ?? false;
    const planned = isPackage
      ? plannedPackageRows(
          product.unasSnapshot?.packageComponents,
          variantIdBySku,
        )
      : [];
    if (
      product.isPackage === isPackage &&
      samePackageRows(product.packageComponents, planned)
    )
      continue;
    // the product's own `updatedAt` moves too: the shop's inventory run reads it, rows alone would go unnoticed
    await transaction.product.update({
      where: { id: product.id },
      data: {
        isPackage,
        updatedAt: new Date(),
        packageComponents: { deleteMany: {}, create: planned },
      },
    });
  }
}
