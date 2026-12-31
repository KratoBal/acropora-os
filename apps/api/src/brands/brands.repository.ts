import { randomUUID } from "node:crypto";

import { Injectable } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import type {
  BrandDetail,
  BrandFact,
  BrandGalleryImage,
  BrandListResponse,
} from "@acropora/types";

import { listOrderBy } from "../common/list-sort.js";
import {
  BRAND_ARCHIVED_EVENT,
  BRAND_EVENT_AGGREGATE_TYPE,
  BRAND_RESTORED_EVENT,
  BRAND_UPDATED_EVENT,
} from "./brand-events.js";
import { BRAND_LIST_SORT } from "./brand-list-sort.js";

import {
  applyBrandSlugChange,
  assertBrandSlugFree,
} from "./brand-slug-change.js";
import type {
  BrandAliasDto,
  BrandListQueryDto,
  CreateBrandDto,
  UpdateBrandDto,
} from "./dto/brand.dto.js";

const include: Prisma.BrandInclude = {
  aliases: { orderBy: [{ source: "asc" }, { alias: "asc" }] },
  _count: { select: { products: true } },
};
const normalize = (value: string) =>
  value
    .replace(/&/g, " and ")
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
const slugify = (value: string) => normalize(value).replace(/ /g, "-");

/**
 * `undefined` leaves the column as it is (the field was not sent); a blank
 * string clears it, the same as `null`, so an emptied form field does not
 * leave a whitespace title behind.
 */
/**
 * THE BRAND PAGE TEMPLATE'S COLUMNS FROM AN UPDATE (card 15b5ad54): an ABSENT key stays out of the data (Prisma leaves the column), `null` clears it (a blank text too);
 * a JSON column is cleared with `Prisma.DbNull`. The rules were judged before this (`brandTemplateErrors`).
 */
function templateData(input: UpdateBrandDto) {
  const data: Prisma.BrandUpdateInput = {};
  const text = (value: string | null | undefined) => blankToNull(value);
  if (input.accentColor !== undefined)
    data.accentColor = text(input.accentColor)?.toLowerCase() ?? null;
  if (input.heroImageUrl !== undefined)
    data.heroImageUrl = text(input.heroImageUrl);
  if (input.heroImageMobileUrl !== undefined)
    data.heroImageMobileUrl = text(input.heroImageMobileUrl);
  if (input.tagline !== undefined) data.tagline = text(input.tagline);
  const json = (value: unknown[] | Record<string, unknown> | null) =>
    value === null ? Prisma.DbNull : (value as Prisma.InputJsonValue);
  if (input.facts !== undefined) data.facts = json(input.facts);
  if (input.gallery !== undefined) data.gallery = json(input.gallery);
  if (input.categoryImages !== undefined)
    data.categoryImages = json(input.categoryImages);
  if (input.showTileSection !== undefined)
    data.showTileSection = input.showTileSection;
  return data;
}

/** The template fields of a stored brand as the detail shows them (an empty list or map is simply absent). */
function templateDetail(brand: {
  accentColor: string | null;
  heroImageUrl: string | null;
  heroImageMobileUrl: string | null;
  tagline: string | null;
  facts: unknown;
  gallery: unknown;
  categoryImages: unknown;
  showTileSection: boolean;
}) {
  const list = <T>(value: unknown): T[] | undefined =>
    Array.isArray(value) && value.length > 0 ? (value as T[]) : undefined;
  const map =
    brand.categoryImages &&
    typeof brand.categoryImages === "object" &&
    !Array.isArray(brand.categoryImages) &&
    Object.keys(brand.categoryImages).length > 0
      ? (brand.categoryImages as Record<string, string>)
      : undefined;
  return {
    accentColor: brand.accentColor ?? undefined,
    heroImageUrl: brand.heroImageUrl ?? undefined,
    heroImageMobileUrl: brand.heroImageMobileUrl ?? undefined,
    tagline: brand.tagline ?? undefined,
    facts: list<BrandFact>(brand.facts),
    gallery: list<BrandGalleryImage>(brand.gallery),
    categoryImages: map,
    showTileSection: brand.showTileSection,
  };
}

function blankToNull(value: string | null | undefined) {
  if (value === undefined) return undefined;
  return value?.trim() ? value.trim() : null;
}

@Injectable()
export class BrandsRepository extends Repository {
  constructor() {
    super(prisma);
  }

  async list(query: BrandListQueryDto): Promise<BrandListResponse> {
    const where: Prisma.BrandWhereInput = {
      ...(query.status === "ALL"
        ? {}
        : { isActive: query.status === "ACTIVE" }),
      ...(query.source ? { aliases: { some: { source: query.source } } } : {}),
      ...(query.hasProducts === undefined
        ? {}
        : { products: query.hasProducts ? { some: {} } : { none: {} } }),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: "insensitive" } },
              { slug: { contains: query.search, mode: "insensitive" } },
              {
                aliases: {
                  some: {
                    alias: { contains: query.search, mode: "insensitive" },
                  },
                },
              },
            ],
          }
        : {}),
    };
    const [brands, totalItems] = await Promise.all([
      prisma.brand.findMany({
        where,
        include,
        orderBy: listOrderBy(BRAND_LIST_SORT, query.sort, query.direction),
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      prisma.brand.count({ where }),
    ]);
    const items = await Promise.all(
      brands.map((brand) => this.toDetail(brand)),
    );
    return {
      items,
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / query.pageSize),
      },
    };
  }

  async detail(id: string): Promise<BrandDetail | null> {
    const brand = await prisma.brand.findUnique({ where: { id }, include });
    return brand ? this.toDetail(brand) : null;
  }

  create(input: CreateBrandDto, actorId: string) {
    const name = input.name.trim();
    const normalizedName = normalize(name);
    return prisma.$transaction(
      async (tx) => {
        if (
          await tx.brandAlias.findFirst({
            where: { normalizedAlias: normalizedName },
          })
        )
          throw new Error("IDENTITY_CONFLICT");
        const aliases = input.aliases.filter(
          (alias) => normalize(alias.alias) !== normalizedName,
        );
        await assertBrandSlugFree(tx, slugify(name), null);
        const brand = await tx.brand.create({
          data: {
            name,
            normalizedName,
            slug: slugify(name),
            description: input.description?.trim(),
            websiteUrl: input.websiteUrl,
            logoUrl: input.logoUrl,
            aliases: {
              create: aliases.map((alias) => ({
                alias: alias.alias.trim(),
                normalizedAlias: normalize(alias.alias),
                source: alias.source.toUpperCase(),
                sourceExternalId: alias.sourceExternalId,
                isPreferred: alias.isPreferred,
              })),
            },
          },
          include,
        });
        if (input.unasExternalId)
          await tx.externalReference.create({
            data: {
              system: "UNAS",
              entityType: "BRAND",
              entityId: brand.id,
              externalId: input.unasExternalId,
              externalKey: name,
            },
          });
        await this.event(tx, "brand.created", brand.id, actorId, { name });
        return this.toDetail(brand, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  update(id: string, input: UpdateBrandDto, actorId: string) {
    return prisma.$transaction(
      async (tx) => {
        const existing = await tx.brand.findUniqueOrThrow({ where: { id } });
        const name = input.name?.trim();
        if (
          name &&
          (await tx.brandAlias.findFirst({
            where: {
              normalizedAlias: normalize(name),
              brandId: { not: id },
            },
          }))
        )
          throw new Error("IDENTITY_CONFLICT");
        // t11: az átnevezés a márkaoldal címét is cseréli (barracuda #1678 C)
        const ujSlug = name ? slugify(name) : existing.slug;
        if (ujSlug !== existing.slug) await assertBrandSlugFree(tx, ujSlug, id);
        // a csere a frissítés ELŐTT: az átirányítás-zárat a tranzakció elején
        // kell kérni (redirect.repository.ts); egy STALE_UPDATE az egészet
        // visszagörgeti, a történet-sorral és a 301-gyel együtt
        await applyBrandSlugChange(tx, {
          brandId: id,
          from: existing.slug,
          to: ujSlug,
          actorId,
        });
        const changed = await tx.brand.updateMany({
          where: { id, updatedAt: new Date(input.expectedUpdatedAt) },
          data: {
            ...(name
              ? { name, normalizedName: normalize(name), slug: slugify(name) }
              : {}),
            description: input.description,
            websiteUrl: input.websiteUrl,
            logoUrl: input.logoUrl,
            seoTitle: blankToNull(input.seoTitle),
            metaDescription: blankToNull(input.metaDescription),
            intro: blankToNull(input.intro),
            merchantBrandName: blankToNull(input.merchantBrandName),
            ...templateData(input),
          },
        });
        if (changed.count !== 1) throw new Error("STALE_UPDATE");
        await this.event(tx, BRAND_UPDATED_EVENT, id, actorId, {
          previousName: existing.name,
          name: name ?? existing.name,
          previousSlug: existing.slug,
          slug: ujSlug,
        });
        const brand = await tx.brand.findUniqueOrThrow({
          where: { id },
          include,
        });
        return this.toDetail(brand, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  setArchived(id: string, archived: boolean, actorId: string) {
    return prisma.$transaction(
      async (tx) => {
        const brand = await tx.brand.update({
          where: { id },
          data: {
            isActive: !archived,
            archivedAt: archived ? new Date() : null,
          },
          include,
        });
        await this.event(
          tx,
          archived ? BRAND_ARCHIVED_EVENT : BRAND_RESTORED_EVENT,
          id,
          actorId,
          { name: brand.name },
        );
        return this.toDetail(brand, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  addAlias(brandId: string, input: BrandAliasDto, actorId: string) {
    return prisma.$transaction(
      async (tx) => {
        const brand = await tx.brand.findUniqueOrThrow({
          where: { id: brandId },
        });
        const normalizedAlias = normalize(input.alias);
        if (normalizedAlias === brand.normalizedName)
          throw new Error("CANONICAL_ALIAS");
        if (
          await tx.brand.findFirst({
            where: { normalizedName: normalizedAlias, id: { not: brandId } },
          })
        )
          throw new Error("IDENTITY_CONFLICT");
        await tx.brandAlias.create({
          data: {
            brandId,
            alias: input.alias.trim(),
            normalizedAlias,
            source: input.source.toUpperCase(),
            sourceExternalId: input.sourceExternalId,
            isPreferred: input.isPreferred,
          },
        });
        await this.event(tx, "brand.alias-added", brandId, actorId, {
          alias: input.alias,
          source: input.source,
        });
        const result = await tx.brand.findUniqueOrThrow({
          where: { id: brandId },
          include,
        });
        return this.toDetail(result, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  async updateAlias(
    brandId: string,
    aliasId: string,
    input: BrandAliasDto,
    actorId: string,
  ) {
    return prisma.$transaction(
      async (tx) => {
        const alias = await tx.brandAlias.findFirstOrThrow({
          where: { id: aliasId, brandId },
        });
        if (
          input.expectedUpdatedAt &&
          alias.updatedAt.getTime() !==
            new Date(input.expectedUpdatedAt).getTime()
        )
          throw new Error("STALE_UPDATE");
        const normalizedAlias = normalize(input.alias);
        if (
          await tx.brand.findFirst({
            where: { normalizedName: normalizedAlias, id: { not: brandId } },
          })
        )
          throw new Error("IDENTITY_CONFLICT");
        await tx.brandAlias.update({
          where: { id: aliasId },
          data: {
            alias: input.alias.trim(),
            normalizedAlias,
            source: input.source.toUpperCase(),
            sourceExternalId: input.sourceExternalId,
            isPreferred: input.isPreferred,
          },
        });
        await this.event(tx, "brand.alias-updated", brandId, actorId, {
          alias: input.alias,
        });
        const brand = await tx.brand.findUniqueOrThrow({
          where: { id: brandId },
          include,
        });
        return this.toDetail(brand, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  removeAlias(brandId: string, aliasId: string, actorId: string) {
    return prisma.$transaction(
      async (tx) => {
        const alias = await tx.brandAlias.findFirstOrThrow({
          where: { id: aliasId, brandId },
        });
        await tx.brandAlias.delete({ where: { id: aliasId } });
        await this.event(tx, "brand.alias-removed", brandId, actorId, {
          alias: alias.alias,
        });
        const brand = await tx.brand.findUniqueOrThrow({
          where: { id: brandId },
          include,
        });
        return this.toDetail(brand, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private async toDetail(
    brand: any,
    client: any = prisma,
  ): Promise<BrandDetail> {
    const [mappings, reviewReferenceCount] = await Promise.all([
      client.externalReference.findMany({
        where: { entityType: "BRAND", entityId: brand.id },
        orderBy: [{ system: "asc" }, { externalId: "asc" }],
      }),
      client.brandResolutionReview.count({
        where: {
          OR: [
            { proposedBrandKey: brand.normalizedName },
            { resolvedBrandKey: brand.normalizedName },
          ],
        },
      }),
    ]);
    return {
      id: brand.id,
      name: brand.name,
      normalizedName: brand.normalizedName,
      slug: brand.slug,
      description: brand.description ?? undefined,
      websiteUrl: brand.websiteUrl ?? undefined,
      logoUrl: brand.logoUrl ?? undefined,
      seoTitle: brand.seoTitle ?? undefined,
      metaDescription: brand.metaDescription ?? undefined,
      intro: brand.intro ?? undefined,
      merchantBrandName: brand.merchantBrandName ?? undefined,
      ...templateDetail(brand),
      isActive: brand.isActive,
      archivedAt: brand.archivedAt?.toISOString(),
      metadata: brand.metadata ?? undefined,
      aliases: brand.aliases.map((alias: any) => ({
        ...alias,
        sourceExternalId: alias.sourceExternalId ?? undefined,
        createdAt: alias.createdAt.toISOString(),
        updatedAt: alias.updatedAt.toISOString(),
      })),
      externalMappings: mappings.map((mapping: any) => ({
        id: mapping.id,
        system: mapping.system,
        externalId: mapping.externalId,
        externalKey: mapping.externalKey ?? undefined,
      })),
      usage: { productCount: brand._count.products, reviewReferenceCount },
      createdAt: brand.createdAt.toISOString(),
      updatedAt: brand.updatedAt.toISOString(),
    };
  }

  private event(
    tx: Prisma.TransactionClient,
    eventType: string,
    aggregateId: string,
    actorUserId: string,
    payload: Prisma.JsonObject,
  ) {
    return tx.domainEvent.create({
      data: {
        id: randomUUID(),
        eventType,
        aggregateType: BRAND_EVENT_AGGREGATE_TYPE,
        aggregateId,
        actorUserId,
        payload,
        occurredAt: new Date(),
        schemaVersion: 1,
      },
    });
  }
}

export { normalize as normalizeBrandName };
