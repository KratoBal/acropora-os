import { Injectable } from "@nestjs/common";
import { prisma, type Prisma } from "@acropora/database";
import type {
  MediaCollectionMemberMode,
  MediaTagExpression,
} from "@acropora/types";

export interface MediaCollectionRow {
  id: string;
  name: string;
  description: string | null;
  /** As stored: the service checks it (`mediaTagExpressionProblem`) before it uses it. */
  expression: unknown;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
  included: number;
  excluded: number;
}

const SELECT = {
  id: true,
  name: true,
  description: true,
  expression: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { displayName: true } },
} as const;

/** The name as the uniqueness sees it: trimmed, runs of spaces made one, lower case (Hungarian rules). */
export const nameKeyOf = (name: string): string =>
  cleanName(name).toLocaleLowerCase("hu-HU");

/** The name as it is stored: composed form (an "Á" typed or pasted as A plus an accent is the same letter), trimmed, runs of spaces made one. */
export const cleanName = (name: string): string =>
  name.normalize("NFC").trim().replace(/\s+/g, " ");

/** THE COLLECTIONS AND THEIR HAND LISTS (card b4058c7e). Nothing here evaluates an expression: that is the tag search's, one engine. */
@Injectable()
export class MediaCollectionRepository {
  /** Every collection by name, with how many pictures were put in and taken out by hand. */
  async list(): Promise<MediaCollectionRow[]> {
    const [rows, counts] = await Promise.all([
      prisma.mediaCollection.findMany({
        orderBy: [{ nameKey: "asc" }],
        select: SELECT,
      }),
      prisma.mediaCollectionMember.groupBy({
        by: ["collectionId", "mode"],
        _count: { _all: true },
      }),
    ]);
    const countOf = (collectionId: string, mode: MediaCollectionMemberMode) =>
      counts.find((c) => c.collectionId === collectionId && c.mode === mode)
        ?._count._all ?? 0;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      expression: r.expression,
      createdByName: r.createdBy?.displayName ?? null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      included: countOf(r.id, "INCLUDE"),
      excluded: countOf(r.id, "EXCLUDE"),
    }));
  }

  async find(id: string): Promise<MediaCollectionRow | null> {
    const r = await prisma.mediaCollection.findUnique({
      where: { id },
      select: SELECT,
    });
    if (!r) return null;
    const [included, excluded] = await Promise.all([
      prisma.mediaCollectionMember.count({
        where: { collectionId: id, mode: "INCLUDE" },
      }),
      prisma.mediaCollectionMember.count({
        where: { collectionId: id, mode: "EXCLUDE" },
      }),
    ]);
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      expression: r.expression,
      createdByName: r.createdBy?.displayName ?? null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      included,
      excluded,
    };
  }

  /** The id of the collection that already has this name (as the uniqueness sees it), or null. */
  async idByName(name: string): Promise<string | null> {
    return (
      (
        await prisma.mediaCollection.findUnique({
          where: { nameKey: nameKeyOf(name) },
          select: { id: true },
        })
      )?.id ?? null
    );
  }

  /** A name taken between the check and the write is the database's refusal: `null` here, never a second row. */
  async create(input: {
    name: string;
    description: string | null;
    expression: MediaTagExpression;
    createdById: string;
  }): Promise<string | null> {
    try {
      return (
        await prisma.mediaCollection.create({
          data: {
            name: cleanName(input.name),
            nameKey: nameKeyOf(input.name),
            description: input.description,
            expression: input.expression as unknown as Prisma.InputJsonValue,
            createdById: input.createdById,
          },
          select: { id: true },
        })
      ).id;
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  /** `false`: there is no such collection. A name taken by another is `"name_taken"`. */
  async update(
    id: string,
    input: {
      name?: string;
      description?: string | null;
      expression?: MediaTagExpression;
    },
  ): Promise<boolean | "name_taken"> {
    try {
      await prisma.mediaCollection.update({
        where: { id },
        data: {
          ...(input.name !== undefined
            ? {
                name: cleanName(input.name),
                nameKey: nameKeyOf(input.name),
              }
            : {}),
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
          ...(input.expression !== undefined
            ? {
                expression:
                  input.expression as unknown as Prisma.InputJsonValue,
              }
            : {}),
        },
      });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return "name_taken";
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  /** The collection and, with it, its hand lists (cascade). `false`: there was none. */
  async remove(id: string): Promise<boolean> {
    try {
      await prisma.mediaCollection.delete({ where: { id } });
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  /** The two hand lists of one collection: the pictures put in and the pictures taken out. */
  async hand(collectionId: string): Promise<{
    include: string[];
    exclude: string[];
  }> {
    const rows = await prisma.mediaCollectionMember.findMany({
      where: { collectionId },
      select: { assetId: true, mode: true },
      orderBy: { assetId: "asc" },
    });
    return {
      include: rows.filter((r) => r.mode === "INCLUDE").map((r) => r.assetId),
      exclude: rows.filter((r) => r.mode === "EXCLUDE").map((r) => r.assetId),
    };
  }

  /** One picture's hand row in every collection that has one. */
  async handRowsOfAsset(
    assetId: string,
  ): Promise<Array<{ collectionId: string; mode: MediaCollectionMemberMode }>> {
    return prisma.mediaCollectionMember.findMany({
      where: { assetId },
      select: { collectionId: true, mode: true },
    });
  }

  /** Put the picture in or take it out by hand: one row, replaced when there already is one (a picture is never both). */
  async setMember(
    collectionId: string,
    assetId: string,
    mode: MediaCollectionMemberMode,
    addedById: string,
  ): Promise<void> {
    await prisma.mediaCollectionMember.upsert({
      where: { collectionId_assetId: { collectionId, assetId } },
      create: { collectionId, assetId, mode, addedById },
      update: { mode, addedById, createdAt: new Date() },
    });
  }

  /** Back to the rule: the hand row goes. `false`: there was none. */
  async clearMember(collectionId: string, assetId: string): Promise<boolean> {
    return (
      (
        await prisma.mediaCollectionMember.deleteMany({
          where: { collectionId, assetId },
        })
      ).count > 0
    );
  }
}

const codeOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
const isUniqueViolation = (error: unknown): boolean =>
  codeOf(error) === "P2002";
const isNotFound = (error: unknown): boolean => codeOf(error) === "P2025";
