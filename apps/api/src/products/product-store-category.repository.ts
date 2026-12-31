import { randomUUID } from "node:crypto";

import { Inject, Injectable, Optional } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import type {
  ProductStoreCategories,
  ProductStoreCategoryAssignment,
  StoreCategoryOption,
} from "@acropora/types";

import {
  checkStoreCategoryAssignments,
  storeCategoryLabel,
  type StoreCategoryRefusal,
} from "./store-category/product-store-category-rules.js";
import { lockStoreCategoryTree } from "./store-category/store-category-tree-lock.js";

interface TreeRow {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  isActive: boolean;
}

interface AssignmentRow {
  storeCategoryId: string;
  isPrimary: boolean;
}

interface ProductFacts {
  id: string;
  origin: string | null;
  catalogAuthority: string | null;
  webshopSellable?: boolean;
}

interface StoreCategoryReads {
  product: { findUnique(args: unknown): Promise<ProductFacts | null> };
  storeCategory: { findMany(args: unknown): Promise<TreeRow[]> };
  storeCategoryProduct: { findMany(args: unknown): Promise<AssignmentRow[]> };
}

interface StoreCategoryTransaction extends StoreCategoryReads {
  product: StoreCategoryReads["product"] & {
    update(args: unknown): Promise<unknown>;
  };
  storeCategoryProduct: StoreCategoryReads["storeCategoryProduct"] & {
    deleteMany(args: unknown): Promise<unknown>;
    createMany(args: unknown): Promise<unknown>;
  };
  auditLog: { create(args: unknown): Promise<unknown> };
  domainEvent: { create(args: unknown): Promise<unknown> };
  $executeRaw(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<number>;
}

export interface ProductStoreCategoryDatabase extends StoreCategoryReads {
  $transaction<T>(
    operation: (transaction: StoreCategoryTransaction) => Promise<T>,
    options: { isolationLevel: "Serializable" },
  ): Promise<T>;
}

export const PRODUCT_STORE_CATEGORY_DATABASE = Symbol(
  "PRODUCT_STORE_CATEGORY_DATABASE",
);

export type ProductStoreCategoryRefusal =
  | StoreCategoryRefusal
  | "PRODUCT_NOT_FOUND"
  | "NOT_LOCAL_PRODUCT"
  | "SELLABLE_NEEDS_CATEGORY";

export class ProductStoreCategoryRefused extends Error {
  constructor(readonly refusal: ProductStoreCategoryRefusal) {
    super(refusal);
  }
}

const TREE_SELECT = {
  id: true,
  parentId: true,
  name: true,
  slug: true,
  isActive: true,
} as const;

const TREE_ORDER = [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }];

/**
 * KINEK ÁLLÍTHATÓ A BOLTI BESOROLÁSA (task os-webshop-kategoria-felulir, acrobot 74669): minden TERMÉKNEK, aminek ismert a gazdája (UNAS vagy ACROPORA). Az ismeretlen gazdájú (null) termék marad
 * kívül: nem tudjuk, honnan jött.
 */
const isEditable = (product: ProductFacts) =>
  product.catalogAuthority === "UNAS" ||
  product.catalogAuthority === "ACROPORA";

@Injectable()
export class ProductStoreCategoryRepository extends Repository {
  private readonly storeDatabase: ProductStoreCategoryDatabase;

  constructor(
    @Optional()
    @Inject(PRODUCT_STORE_CATEGORY_DATABASE)
    database?: ProductStoreCategoryDatabase,
  ) {
    super(prisma);
    this.storeDatabase =
      database ?? (prisma as unknown as ProductStoreCategoryDatabase);
  }

  /** A teljes kategóriafa a választóhoz, a szülőkkel együtt kiírt címkével. */
  async options(): Promise<StoreCategoryOption[]> {
    const rows = await this.storeDatabase.storeCategory.findMany({
      select: TREE_SELECT,
      orderBy: TREE_ORDER,
    });
    const byId = new Map(rows.map((row) => [row.id, row] as const));
    return rows.map((row) => ({
      ...row,
      label: storeCategoryLabel(row.id, byId),
    }));
  }

  async find(productId: string): Promise<ProductStoreCategories | null> {
    const product = await this.storeDatabase.product.findUnique({
      where: { id: productId },
      select: { id: true, origin: true, catalogAuthority: true },
    });
    if (!product) return null;
    return this.read(this.storeDatabase, product);
  }

  private async read(
    reads: StoreCategoryReads,
    product: ProductFacts,
  ): Promise<ProductStoreCategories> {
    const [tree, assigned] = await Promise.all([
      reads.storeCategory.findMany({
        select: TREE_SELECT,
        orderBy: TREE_ORDER,
      }),
      reads.storeCategoryProduct.findMany({
        where: { productId: product.id },
        select: { storeCategoryId: true, isPrimary: true },
        orderBy: [{ isPrimary: "desc" }, { sortOrder: "asc" }, { id: "asc" }],
      }),
    ]);
    const byId = new Map(tree.map((row) => [row.id, row] as const));
    return {
      productId: product.id,
      editable: isEditable(product),
      assignments: assigned.map((row) => ({
        storeCategoryId: row.storeCategoryId,
        isPrimary: row.isPrimary,
        label: storeCategoryLabel(row.storeCategoryId, byId),
      })),
    };
  }

  /**
   * A LISTA CSERÉJE, EGY SERIALIZABLE TRANZAKCIÓBAN: a szabály és az írás ugyanazon az állapoton fut. Ismert gazdájú termékre (`isEditable`), a UNAS-gazdájúra is (task os-webshop-kategoria-felulir,
   * acrobot 74669): a betöltő a UNAS-fából csak azt a terméket sorolja, amelyiknek még nincs bolti besorolása, egy besorolt termék új UNAS-kategóriája a bolti sorokat nem írja át, tehát a kézi sor nem
   * kerül szembe vele (a korábbi aggály, hogy a vetítés forrása UNAS-fáról a webshop-fára váltana, ezzel a döntéssel megszűnt: a bolti fa az OS-é). A termék `updatedAt`-ja
   * mozdul, mert a vetítés esedékesség-vizsgálata a kategória-sorokat nem látja (nincs `updatedAt` rajtuk), és enélkül a változás csak a következő teljes körben jutna ki.
   */
  async replace(
    productId: string,
    assignments: readonly ProductStoreCategoryAssignment[],
    actorUserId: string,
    now: Date = new Date(),
  ): Promise<ProductStoreCategories> {
    return this.storeDatabase.$transaction(
      async (transaction) => {
        // the store tree's write lock first (barracuda, #3479): a concurrent deletion of the category would cascade this assignment away
        await lockStoreCategoryTree(transaction);
        const product = await transaction.product.findUnique({
          where: { id: productId },
          select: {
            id: true,
            origin: true,
            catalogAuthority: true,
            webshopSellable: true,
          },
        });
        if (!product)
          throw new ProductStoreCategoryRefused("PRODUCT_NOT_FOUND");
        if (!isEditable(product))
          throw new ProductStoreCategoryRefused("NOT_LOCAL_PRODUCT");
        // a vásárolható termék nem veszítheti el a kategóriáját: az előfeltétel a bekapcsolásnál ellenőriz, ez zárja az ellenkező irányt (barracuda 71396, 2. megjegyzés)
        if (product.webshopSellable && assignments.length === 0)
          throw new ProductStoreCategoryRefused("SELLABLE_NEEDS_CATEGORY");
        const tree = await transaction.storeCategory.findMany({
          select: TREE_SELECT,
          orderBy: TREE_ORDER,
        });
        const refusal = checkStoreCategoryAssignments(
          assignments,
          new Map(tree.map((row) => [row.id, row] as const)),
        );
        if (refusal) throw new ProductStoreCategoryRefused(refusal);
        const before = await transaction.storeCategoryProduct.findMany({
          where: { productId },
          select: { storeCategoryId: true, isPrimary: true },
          orderBy: [{ isPrimary: "desc" }, { sortOrder: "asc" }, { id: "asc" }],
        });
        await transaction.storeCategoryProduct.deleteMany({
          where: { productId },
        });
        if (assignments.length > 0)
          await transaction.storeCategoryProduct.createMany({
            data: [...assignments]
              .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
              .map((item, index) => ({
                productId,
                storeCategoryId: item.storeCategoryId,
                isPrimary: item.isPrimary,
                sortOrder: index,
              })),
          });
        await transaction.product.update({
          where: { id: productId },
          data: { updatedAt: now },
        });
        const metadata = {
          productId,
          before: before.map((row) => ({
            storeCategoryId: row.storeCategoryId,
            isPrimary: row.isPrimary,
          })),
          after: assignments.map((item) => ({
            storeCategoryId: item.storeCategoryId,
            isPrimary: item.isPrimary,
          })),
        } satisfies Prisma.JsonObject;
        await transaction.auditLog.create({
          data: {
            userId: actorUserId,
            action: "product.store-categories.set",
            entityType: "Product",
            entityId: productId,
            metadata,
          },
        });
        await transaction.domainEvent.create({
          data: {
            id: randomUUID(),
            eventType: "product.store-categories.set",
            aggregateType: "Product",
            aggregateId: productId,
            actorUserId,
            payload: metadata,
            occurredAt: now,
          },
        });
        return this.read(transaction, product);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }
}
