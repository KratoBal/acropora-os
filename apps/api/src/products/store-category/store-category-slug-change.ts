import type { Prisma } from "@acropora/database";

import {
  lockRedirectWrites,
  PrismaRedirectStore,
} from "../redirect/redirect.repository.js";
import { storefrontCategoryPath } from "../redirect/redirect-path.js";
import {
  writeRedirect,
  type WriteRedirectInput,
} from "../redirect/redirect-writer.js";

/**
 * A STORE CATEGORY'S SLUG CHANGE (category manager, card adf9ee85): the brand's pattern (`brand-slug-change.ts`). The old slug goes into
 * the slug history, and a 301 leads from the old category address to the new one.
 *
 * THE ADDRESS IS THE STOREFRONT'S REAL ONE, `/hu/categories/<slug>` (`storefrontCategoryPath`): the store category's slug is the Medusa
 * category's handle, and the storefront serves `categories/[...category]`. The earlier `webshopCategoryPath` (`/hu/kategoria/…`) does not
 * exist on the storefront, so a redirect written to it would lead nowhere.
 */
export type StoreCategorySlugTx = Pick<
  Prisma.TransactionClient,
  "slugHistory" | "storeCategory"
>;

export interface StoreCategorySlugDeps<T> {
  lock: (tx: T) => Promise<void>;
  write: (tx: T, input: WriteRedirectInput) => Promise<unknown>;
}

const defaultDeps: StoreCategorySlugDeps<Prisma.TransactionClient> = {
  lock: lockRedirectWrites,
  write: (tx, input) => writeRedirect(new PrismaRedirectStore(tx), input),
};

/** The slug is free: no OTHER store category holds it now, and none held it before (its old address redirects to that one). */
export async function assertStoreCategorySlugFree(
  tx: StoreCategorySlugTx,
  slug: string,
  categoryId: string | null,
): Promise<void> {
  const [current, history] = await Promise.all([
    tx.storeCategory.findFirst({
      where: { slug, ...(categoryId ? { id: { not: categoryId } } : {}) },
      select: { id: true },
    }),
    tx.slugHistory.findFirst({
      where: {
        entityType: "STORE_CATEGORY",
        slug,
        ...(categoryId ? { entityId: { not: categoryId } } : {}),
      },
      select: { id: true },
    }),
  ]);
  if (current || history) throw new Error("SLUG_TAKEN");
}

/** The old slug into the history and a 301 to the new address. The caller writes the new slug on the row in the same transaction. */
export async function applyStoreCategorySlugChange<
  T extends StoreCategorySlugTx,
>(
  tx: T,
  input: {
    categoryId: string;
    from: string;
    to: string;
    actorId?: string | null;
  },
  deps: StoreCategorySlugDeps<T> = defaultDeps as unknown as StoreCategorySlugDeps<T>,
): Promise<boolean> {
  if (input.from === input.to) return false;
  await deps.lock(tx);
  // taking back a slug it held before: its own history row goes, so the address is live again
  await tx.slugHistory.deleteMany({
    where: {
      entityType: "STORE_CATEGORY",
      entityId: input.categoryId,
      slug: input.to,
    },
  });
  await tx.slugHistory.create({
    data: {
      entityType: "STORE_CATEGORY",
      entityId: input.categoryId,
      slug: input.from,
      replacedById: input.actorId ?? null,
    },
  });
  await deps.write(tx, {
    source: storefrontCategoryPath(input.from),
    destination: storefrontCategoryPath(input.to),
    reason: "SLUG_CHANGE",
    entityType: "STORE_CATEGORY",
    entityId: input.categoryId,
    createdById: input.actorId ?? null,
    onExisting: "replace",
    destinationIsLive: true,
  });
  return true;
}
