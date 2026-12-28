import type { prisma } from "@acropora/database";

import { MEDUSA_PRODUCT_REFERENCE } from "./medusa-product-link.repository.js";

/**
 * A PRODUCT THAT REACHES THE SHOP LATER JOINS THE LISTS THAT NAME IT (card ffeb7311; found by barracuda on #3692).
 *
 * The projection writes the similar products, the accessories and the package components of a product as SHOP ids, and leaves out the ones that are not in the
 * shop yet. When such a one gets there, the row of the product that names it does not move, so its list stayed short. For the relations the nightly rebuild of
 * the relation rows has been covering this by making every product due each day; it stops with the UNAS import, and it never covered the packages.
 *
 * THE LINK'S OWN AGE DECIDES, nothing is written: a product is due when something it names got its shop link AFTER the product went out last. The projection
 * stamps a whole run with the time the run began, so a product sent before the one it names, in the same run, is due as well, and one sent after it is due
 * once more for nothing. A product that never went out is the general rule's.
 */
type Database = Pick<
  typeof prisma,
  | "externalReference"
  | "product"
  | "productPackageComponent"
  | "productRelation"
>;

/** An `in` list without an upper bound fails at the bound-parameter limit of Postgres (#2019). */
const SLICE = 1_000;

async function inSlices<T>(
  ids: readonly string[],
  read: (slice: string[]) => Promise<T[]>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += SLICE)
    rows.push(...(await read(ids.slice(i, i + SLICE))));
  return rows;
}

export async function productsNamingNewlyLinked(
  db: Database,
  since: Date,
): Promise<string[]> {
  const links = await db.externalReference.findMany({
    where: { ...MEDUSA_PRODUCT_REFERENCE, createdAt: { gt: since } },
    select: { entityId: true, createdAt: true },
  });
  if (!links.length) return [];
  const linkedAt = new Map(links.map((l) => [l.entityId, l.createdAt]));
  const newlyLinked = [...linkedAt.keys()];

  /** The product that names -> when the latest of those it names got its link. */
  const latest = new Map<string, Date>();
  const names = (productId: string, at: Date | undefined) => {
    const known = latest.get(productId);
    if (at && (!known || at > known)) latest.set(productId, at);
  };

  for (const row of await inSlices(newlyLinked, (ids) =>
    db.productRelation.findMany({
      where: { targetProductId: { in: ids } },
      select: { sourceProductId: true, targetProductId: true },
    }),
  ))
    names(row.sourceProductId, linkedAt.get(row.targetProductId));

  // a package names its components by variant (the stored composition, as the projection reads it)
  for (const row of await inSlices(newlyLinked, (ids) =>
    db.productPackageComponent.findMany({
      where: {
        packageProduct: { isPackage: true },
        componentVariant: { productId: { in: ids } },
      },
      select: {
        packageProductId: true,
        componentVariant: { select: { productId: true } },
      },
    }),
  ))
    names(row.packageProductId, linkedAt.get(row.componentVariant.productId));
  if (!latest.size) return [];

  const sent = (
    await inSlices([...latest.keys()], (ids) =>
      db.externalReference.findMany({
        where: { ...MEDUSA_PRODUCT_REFERENCE, entityId: { in: ids } },
        select: { entityId: true, lastSyncedAt: true },
        orderBy: { entityId: "asc" },
      }),
    )
  )
    .filter((l) => l.lastSyncedAt && latest.get(l.entityId)! > l.lastSyncedAt)
    .map((l) => l.entityId);
  const shown = new Set(
    (
      await inSlices(sent, (ids) =>
        db.product.findMany({
          where: { id: { in: ids }, isActive: true, webshopExcluded: false },
          select: { id: true },
        }),
      )
    ).map((p) => p.id),
  );
  return sent.filter((id) => shown.has(id));
}
