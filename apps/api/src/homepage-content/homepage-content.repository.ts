import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type { HomepageBrand, HomepageContentInput } from "@acropora/types";

import { shownPrice } from "../products/shown-price.js";
import type {
  HomepageContentRow,
  HomepageContentStore,
  HomepageFeaturedRow,
} from "./homepage-content.service.js";

/** The fixed advisory-lock key of the "Egyedi korallok" band (any constant, used only here). */
export const FEATURED_LOCK_KEY = 7290012601n;

/** The home page content in Postgres: one row per key, written whole. */
@Injectable()
export class HomepageContentRepository implements HomepageContentStore {
  find(key: string): Promise<HomepageContentRow | null> {
    return prisma.homepageContent.findUnique({ where: { key } });
  }

  async featuredList(): Promise<HomepageFeaturedRow[]> {
    const rows = await prisma.homepageFeaturedProduct.findMany({
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        productId: true,
        sortOrder: true,
        product: {
          select: {
            name: true,
            images: {
              orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
              take: 1,
              select: { url: true },
            },
            catalogAuthority: true,
            unasSnapshot: {
              select: { grossPrice: true, saleGrossPrice: true },
            },
            // the first active variant, in the product list's order: it gives the own price
            variants: {
              where: { isActive: true },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              take: 1,
              select: {
                sellingGrossPrice: true,
                sellingPriceCurrency: true,
                sellingSaleGrossPrice: true,
                sellingSaleStartsAt: true,
                sellingSaleEndsAt: true,
              },
            },
          },
        },
      },
    });
    const now = new Date();
    return rows.map((row) => ({
      productId: row.productId,
      name: row.product.name,
      sortOrder: row.sortOrder,
      imageUrl: row.product.images[0]?.url ?? null,
      grossPrice: shownPrice({
        catalogAuthority: row.product.catalogAuthority,
        mirror: row.product.unasSnapshot,
        variant: row.product.variants[0],
        now,
      }).grossPrice,
    }));
  }

  /**
   * THE NEW ORDER, under the band's lock: the list must be exactly the marked
   * products, or nothing is written (a mark or an unmark that ran meanwhile
   * would otherwise be lost or doubled).
   */
  async orderFeatured(
    productIds: readonly string[],
    userId: string,
  ): Promise<"ok" | "mismatch"> {
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(${FEATURED_LOCK_KEY}::bigint)) AS held`;
      const marked = await tx.homepageFeaturedProduct.findMany({
        select: { productId: true },
      });
      const now = new Set(marked.map((row) => row.productId));
      if (
        now.size !== productIds.length ||
        productIds.some((id) => !now.has(id))
      )
        return "mismatch" as const;
      for (const [sortOrder, productId] of productIds.entries())
        await tx.homepageFeaturedProduct.update({
          where: { productId },
          data: { sortOrder, updatedById: userId },
        });
      return "ok" as const;
    });
  }

  async setFeatured(
    productId: string,
    featured: boolean,
    userId: string,
    max: number,
  ): Promise<"ok" | "unknown-product" | "full"> {
    return prisma.$transaction(async (tx) => {
      /*
        ONE LOCK FOR THE WHOLE BAND (barracuda, #1723). The limit is "count
        first, then create", and under READ COMMITTED two concurrent marks both
        see 11 and both create: thirteen rows, and the shop's validator (at most
        12) would then refuse the whole home page record. The advisory lock,
        held to the end of the transaction, makes the count and the create one
        step; unmarking waits too, so a mark never counts a row that is about to
        go. `SELECT 1 FROM (SELECT lock)` because Prisma cannot read the void
        column the bare function returns.
      */
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(${FEATURED_LOCK_KEY}::bigint)) AS held`;
      if (!featured) {
        await tx.homepageFeaturedProduct.deleteMany({ where: { productId } });
        return "ok" as const;
      }
      const product = await tx.product.findUnique({
        where: { id: productId },
        select: { id: true },
      });
      if (!product) return "unknown-product" as const;
      const existing = await tx.homepageFeaturedProduct.findUnique({
        where: { productId },
        select: { id: true },
      });
      if (existing) return "ok" as const;
      const [count, last] = await Promise.all([
        tx.homepageFeaturedProduct.count(),
        tx.homepageFeaturedProduct.findFirst({
          orderBy: { sortOrder: "desc" },
          select: { sortOrder: true },
        }),
      ]);
      if (count >= max) return "full" as const;
      await tx.homepageFeaturedProduct.create({
        data: {
          productId,
          sortOrder: (last?.sortOrder ?? -1) + 1,
          updatedById: userId,
        },
      });
      return "ok" as const;
    });
  }

  setProjection(
    key: string,
    enabled: boolean,
    userId: string,
  ): Promise<HomepageContentRow> {
    return prisma.homepageContent.upsert({
      where: { key },
      // a row nobody has written content to yet: no overrides, slides not set
      create: {
        key,
        texts: {},
        slides: Prisma.DbNull,
        projectionEnabled: enabled,
        updatedById: userId,
      },
      update: { projectionEnabled: enabled, updatedById: userId },
    });
  }

  async brandsByIds(ids: readonly string[]): Promise<HomepageBrand[]> {
    if (!ids.length) return [];
    const rows = await prisma.brand.findMany({
      where: { id: { in: [...ids] } },
      select: {
        id: true,
        name: true,
        slug: true,
        logoUrl: true,
        isActive: true,
        archivedAt: true,
      },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      logoUrl: row.logoUrl,
      shown: row.isActive && !row.archivedAt,
    }));
  }

  save(
    key: string,
    input: HomepageContentInput,
    userId: string,
  ): Promise<HomepageContentRow> {
    // null in a nullable Json column is the database NULL (not set)
    const json = (value: unknown) =>
      value === null
        ? Prisma.DbNull
        : (value as unknown as Prisma.InputJsonValue);
    const data = {
      texts: input.texts as unknown as Prisma.InputJsonValue,
      slides: json(input.slides),
      /*
        ABSENT blocks / footer / newsletter: the column is not written, so an
        editor that does not send them cannot wipe what another one saved.
      */
      ...(input.blocks !== undefined ? { blocks: json(input.blocks) } : {}),
      ...(input.footer !== undefined ? { footer: json(input.footer) } : {}),
      ...(input.brandIds !== undefined
        ? { featuredBrandIds: json(input.brandIds) }
        : {}),
      ...(input.newsletter !== undefined
        ? { newsletter: json(input.newsletter) }
        : {}),
      updatedById: userId,
    };
    return prisma.homepageContent.upsert({
      where: { key },
      create: { key, ...data },
      update: data,
    });
  }
}
