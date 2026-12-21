import { Injectable } from "@nestjs/common";
import { prisma, type Prisma } from "@acropora/database";
import type {
  StoreCategoryAdminDetail,
  StoreCategoryAdminNode,
} from "@acropora/types";

import { MEDUSA_STORE_CATEGORY_REFERENCE } from "../../integrations/medusa/medusa-category.policy.js";
import {
  applyStoreCategorySlugChange,
  assertStoreCategorySlugFree,
} from "./store-category-slug-change.js";
import { lockStoreCategoryTree } from "./store-category-tree-lock.js";
import {
  categorySubtreeIds,
  deleteProblem,
  leftWithoutCategory,
  reorderProblem,
  sortOrdersFor,
  wouldCreateCycle,
  type ReorderProblem,
} from "./store-category-admin-rules.js";

/** The editable columns, as the service hands them over (already validated and normalised). */
export interface StoreCategoryWrite {
  name?: string;
  slug?: string;
  parentId?: string | null;
  seoTitle?: string | null;
  metaDescription?: string | null;
  intro?: string | null;
  descriptionBottom?: string | null;
  imageUrl?: string | null;
  sortOrder?: number;
  isActive?: boolean;
  showInMenu?: boolean;
  showOnHomepage?: boolean;
}

/** A refusal the service turns into an HTTP answer; the repository decides it inside the transaction, where the data cannot move. */
export class StoreCategoryAdminError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "PARENT_NOT_FOUND"
      | "CYCLE"
      | "SLUG_TAKEN"
      | "STALE"
      | "HAS_CHILDREN"
      | "HAS_PRODUCTS"
      | "PROJECTED"
      | "REORDER"
      | "HAS_SELLABLE_PRODUCTS",
    readonly detail?: ReorderProblem,
    /** HAS_SELLABLE_PRODUCTS: how many purchasable products would be left without a category, and the first few of them. */
    readonly affected?: {
      count: number;
      sample: { sku: string | null; name: string }[];
    },
  ) {
    super(code);
  }
}

const nodeSelect = {
  id: true,
  parentId: true,
  name: true,
  slug: true,
  sortOrder: true,
  isActive: true,
  showInMenu: true,
  showOnHomepage: true,
  imageUrl: true,
  _count: { select: { children: true, products: true } },
} satisfies Prisma.StoreCategorySelect;

const detailSelect = {
  ...nodeSelect,
  seoTitle: true,
  metaDescription: true,
  intro: true,
  descriptionBottom: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.StoreCategorySelect;

type NodeRow = Prisma.StoreCategoryGetPayload<{ select: typeof nodeSelect }>;
type DetailRow = Prisma.StoreCategoryGetPayload<{
  select: typeof detailSelect;
}>;

const toNode = (row: NodeRow): StoreCategoryAdminNode => ({
  id: row.id,
  parentId: row.parentId,
  name: row.name,
  slug: row.slug,
  sortOrder: row.sortOrder,
  isActive: row.isActive,
  showInMenu: row.showInMenu,
  showOnHomepage: row.showOnHomepage,
  imageUrl: row.imageUrl,
  productCount: row._count.products,
  childCount: row._count.children,
});

const toDetail = (row: DetailRow): StoreCategoryAdminDetail => ({
  ...toNode(row),
  seoTitle: row.seoTitle,
  metaDescription: row.metaDescription,
  intro: row.intro,
  descriptionBottom: row.descriptionBottom,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * THE CATEGORY MANAGER'S WRITES (card adf9ee85). Only the Acropora store tree (`StoreCategory`); the UNAS mirror (`Category`) is never
 * touched here. Every rule that depends on other rows (parent, cycle, slug, children, products) is checked inside the transaction.
 */
@Injectable()
export class StoreCategoryAdminRepository {
  /*
    A TEST SEAM, A FIELD (not a constructor parameter: Nest would try to inject it). The race spec waits here, after the update has
    read the row and the tree and before it writes, so two transactions are forced to interleave when nothing serialises them. The
    delete waits here too, after its link check, for the projection's link race (medusa-category-link.repository.ts).
  */
  testHooks: { afterRead?: () => Promise<void> } = {};

  /** The whole tree, flat, in sibling order (sort value, then name, then id: the loader's and the projection's order). */
  async tree(): Promise<StoreCategoryAdminNode[]> {
    const rows = await prisma.storeCategory.findMany({
      select: nodeSelect,
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
    });
    return rows.map(toNode);
  }

  async detail(id: string): Promise<StoreCategoryAdminDetail | null> {
    const row = await prisma.storeCategory.findUnique({
      where: { id },
      select: detailSelect,
    });
    return row ? toDetail(row) : null;
  }

  async create(
    data: StoreCategoryWrite & { name: string; slug: string },
  ): Promise<StoreCategoryAdminDetail> {
    return prisma.$transaction(async (tx) => {
      await lockStoreCategoryTree(tx);
      if (data.parentId) await this.assertParent(tx, data.parentId);
      await this.assertSlugFree(tx, data.slug, null);
      const row = await tx.storeCategory.create({
        data: { ...data, parentId: data.parentId ?? null },
        select: detailSelect,
      });
      return toDetail(row);
    });
  }

  async update(
    id: string,
    data: StoreCategoryWrite,
    expectedUpdatedAt: string,
    /** The user behind a slug change (the slug history's `replacedById`, a real user or null). */
    actorId: string | null,
  ): Promise<StoreCategoryAdminDetail> {
    return prisma.$transaction(async (tx) => {
      await lockStoreCategoryTree(tx);
      const current = await tx.storeCategory.findUnique({
        where: { id },
        select: { slug: true, updatedAt: true, isActive: true },
      });
      if (!current) throw new StoreCategoryAdminError("NOT_FOUND");
      // someone saved in between: the form would overwrite what it never saw
      if (current.updatedAt.toISOString() !== expectedUpdatedAt)
        throw new StoreCategoryAdminError("STALE");
      if (data.parentId !== undefined && data.parentId !== null) {
        await this.assertParent(tx, data.parentId);
        const parents = await tx.storeCategory.findMany({
          select: { id: true, parentId: true },
        });
        if (
          wouldCreateCycle(
            id,
            data.parentId,
            new Map(parents.map((p) => [p.id, p.parentId])),
          )
        )
          throw new StoreCategoryAdminError("CYCLE");
      }
      // switching a category off for everybody: say which purchasable products it would leave without a category (card 94f8e5d0)
      if (data.isActive === false && current.isActive)
        await this.assertNoSellableLeftWithout(tx, id);
      await this.testHooks.afterRead?.();
      if (data.slug !== undefined && data.slug !== current.slug) {
        await this.assertSlugFree(tx, data.slug, id);
        await applyStoreCategorySlugChange(tx, {
          categoryId: id,
          from: current.slug,
          to: data.slug,
          actorId,
        });
      }
      /*
        THE WRITE IS THE CONDITION (barracuda, #3479): it only lands on the row version the form was loaded with. A save that
        committed in between changed `updatedAt`, so this matches nothing, and the whole transaction (slug history included) rolls back.
      */
      const written = await tx.storeCategory.updateMany({
        where: { id, updatedAt: current.updatedAt },
        data,
      });
      if (written.count !== 1) throw new StoreCategoryAdminError("STALE");
      const row = await tx.storeCategory.findUniqueOrThrow({
        where: { id },
        select: detailSelect,
      });
      return toDetail(row);
    });
  }

  /**
   * The purchasable products this switch-off would leave without a visible category, read under the tree lock (no assignment moves between the
   * read and the write). The whole tree is read once: the shop hides a category under an inactive PARENT too, so the answer is the effective
   * activity before and after, not the category's own flag (barracuda, #3612).
   */
  private async assertNoSellableLeftWithout(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<void> {
    const nodes = await tx.storeCategory.findMany({
      select: { id: true, parentId: true, isActive: true },
    });
    const tree = new Map(
      nodes.map(
        (node) =>
          [
            node.id,
            { parentId: node.parentId, isActive: node.isActive },
          ] as const,
      ),
    );
    const rows = await tx.product.findMany({
      where: {
        webshopSellable: true,
        storeCategories: {
          some: { storeCategoryId: { in: categorySubtreeIds(id, tree) } },
        },
      },
      select: {
        name: true,
        variants: { select: { sku: true }, orderBy: { sku: "asc" }, take: 1 },
        storeCategories: { select: { storeCategoryId: true } },
      },
      orderBy: { name: "asc" },
    });
    const left = leftWithoutCategory(
      id,
      rows.map((row) => ({
        sku: row.variants[0]?.sku ?? null,
        name: row.name,
        categoryIds: row.storeCategories.map((link) => link.storeCategoryId),
      })),
      tree,
    );
    if (left.length > 0)
      throw new StoreCategoryAdminError("HAS_SELLABLE_PRODUCTS", undefined, {
        count: left.length,
        sample: left.slice(0, 10).map((p) => ({ sku: p.sku, name: p.name })),
      });
  }

  /** One parent's children in a new order: every child exactly once (decided on the rows inside the transaction). */
  async reorder(
    parentId: string | null,
    orderedIds: readonly string[],
  ): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await lockStoreCategoryTree(tx);
      if (parentId) await this.assertParent(tx, parentId);
      const children = await tx.storeCategory.findMany({
        where: { parentId },
        select: { id: true },
      });
      const problem = reorderProblem(
        orderedIds,
        children.map((c) => c.id),
      );
      if (problem) throw new StoreCategoryAdminError("REORDER", problem);
      for (const { id, sortOrder } of sortOrdersFor(orderedIds))
        await tx.storeCategory.update({ where: { id }, data: { sortOrder } });
    });
  }

  /**
   * DELETION, ONLY OF AN EMPTY CATEGORY (acrobot 71699): no child, no product. And not of one the shop already has (a Medusa link):
   * the projection does not delete, so the shop's category would stay on its own; deactivating is the way for that one.
   * Its UNAS mappings go too: the relation would set them to null, and null there means "deliberately unmapped", a decision nobody
   * made. Without the row the UNAS category shows up as not yet decided again. Its slug history goes, so its old slugs are free.
   */
  async remove(id: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await lockStoreCategoryTree(tx);
      const row = await tx.storeCategory.findUnique({
        where: { id },
        select: { _count: { select: { children: true, products: true } } },
      });
      if (!row) throw new StoreCategoryAdminError("NOT_FOUND");
      const problem = deleteProblem({
        childCount: row._count.children,
        productCount: row._count.products,
      });
      if (problem === "has-children")
        throw new StoreCategoryAdminError("HAS_CHILDREN");
      if (problem === "has-products")
        throw new StoreCategoryAdminError("HAS_PRODUCTS");
      const projected = await tx.externalReference.count({
        where: { ...MEDUSA_STORE_CATEGORY_REFERENCE, entityId: id },
      });
      if (projected > 0) throw new StoreCategoryAdminError("PROJECTED");
      await this.testHooks.afterRead?.();
      await tx.unasCategoryMapping.deleteMany({
        where: { storeCategoryId: id },
      });
      await tx.slugHistory.deleteMany({
        where: { entityType: "STORE_CATEGORY", entityId: id },
      });
      await tx.storeCategory.delete({ where: { id } });
    });
  }

  private async assertParent(tx: Prisma.TransactionClient, parentId: string) {
    const parent = await tx.storeCategory.findUnique({
      where: { id: parentId },
      select: { id: true },
    });
    if (!parent) throw new StoreCategoryAdminError("PARENT_NOT_FOUND");
  }

  private async assertSlugFree(
    tx: Prisma.TransactionClient,
    slug: string,
    categoryId: string | null,
  ) {
    try {
      await assertStoreCategorySlugFree(tx, slug, categoryId);
    } catch (error) {
      // only the helper's own answer is a taken slug; a database error stays what it is
      if (error instanceof Error && error.message === "SLUG_TAKEN")
        throw new StoreCategoryAdminError("SLUG_TAKEN");
      throw error;
    }
  }
}
