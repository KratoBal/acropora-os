import { Injectable } from "@nestjs/common";
import { prisma, Prisma } from "@acropora/database";
import type { MediaLinkSubjectType } from "@acropora/types";

/** A link row with the two names the view shows (the linker's, the product's). */
export interface MediaLinkRow {
  id: string;
  assetId: string;
  subjectType: MediaLinkSubjectType;
  subjectId: string;
  note: string | null;
  createdAt: Date;
  createdByName: string | null;
}

const LINK_LIMIT = 100;

/**
 * THE DATABASE SIDE OF THE LINKS (Mediatar slice 3). The only place that touches the `MediaLink` table, so the service can be tested
 * against a fake. A row holds the library's asset id and the record's id and nothing of the picture.
 */
@Injectable()
export class MediaLinkRepository {
  /** One link by its id (the picture through a link starts here), or null. */
  async findById(id: string): Promise<MediaLinkRow | null> {
    const row = await prisma.mediaLink.findUnique({
      where: { id },
      include: { createdBy: { select: { displayName: true } } },
    });
    return row ? toRow(row) : null;
  }

  /** The service ticket's number (a hibajegy or a maintenance sheet), or null when there is no such record. */
  async serviceJobNumber(id: string): Promise<string | null> {
    const row = await prisma.serviceJob.findUnique({
      where: { id },
      select: { jobNumber: true },
    });
    return row?.jobNumber ?? null;
  }

  async serviceJobNumbers(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await prisma.serviceJob.findMany({
      where: { id: { in: ids } },
      select: { id: true, jobNumber: true },
    });
    return new Map(rows.map((r) => [r.id, r.jobNumber]));
  }

  /** The worksheet's number, or null when there is no such worksheet. A worksheet not numbered yet is still a worksheet (the label says so). */
  async worksheetLabel(id: string): Promise<string | null> {
    const row = await prisma.worksheet.findUnique({
      where: { id },
      select: { number: true },
    });
    return row ? worksheetText(row.number) : null;
  }

  async worksheetLabels(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await prisma.worksheet.findMany({
      where: { id: { in: ids } },
      select: { id: true, number: true },
    });
    return new Map(rows.map((r) => [r.id, worksheetText(r.number)]));
  }

  /** The product's name, or null when there is no such product. */
  async productName(id: string): Promise<string | null> {
    const row = await prisma.product.findUnique({
      where: { id },
      select: { name: true },
    });
    return row?.name ?? null;
  }

  async productNames(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await prisma.product.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  listBySubject(
    subjectType: MediaLinkSubjectType,
    subjectId: string,
  ): Promise<MediaLinkRow[]> {
    return this.findRows({ subjectType, subjectId });
  }

  listByAsset(assetId: string): Promise<MediaLinkRow[]> {
    return this.findRows({ assetId });
  }

  /**
   * Creates the link, or returns the one that already exists: the same picture on the same record twice is one link, so a second click
   * (or a retry after a lost answer) changes nothing. `created` says which happened.
   */
  async create(input: {
    assetId: string;
    subjectType: MediaLinkSubjectType;
    subjectId: string;
    note: string | null;
    createdById: string;
  }): Promise<{ row: MediaLinkRow; created: boolean }> {
    try {
      const made = await prisma.mediaLink.create({
        data: input,
        include: { createdBy: { select: { displayName: true } } },
      });
      return { row: toRow(made), created: true };
    } catch (error) {
      if (!(
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ))
        throw error;
      const existing = await prisma.mediaLink.findUniqueOrThrow({
        where: {
          assetId_subjectType_subjectId: {
            assetId: input.assetId,
            subjectType: input.subjectType,
            subjectId: input.subjectId,
          },
        },
        include: { createdBy: { select: { displayName: true } } },
      });
      return { row: toRow(existing), created: false };
    }
  }

  /** Removes one link; false when there was none (already gone). */
  async remove(id: string): Promise<boolean> {
    const done = await prisma.mediaLink.deleteMany({ where: { id } });
    return done.count > 0;
  }

  private async findRows(
    where: Prisma.MediaLinkWhereInput,
  ): Promise<MediaLinkRow[]> {
    const found = await prisma.mediaLink.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: LINK_LIMIT,
      include: { createdBy: { select: { displayName: true } } },
    });
    return found.map(toRow);
  }
}

/** The label of a worksheet: its number, or a plain word while it has none. */
function worksheetText(number: string | null): string {
  return number ?? "Munkalap (szám nélkül)";
}

function toRow(
  row: Prisma.MediaLinkGetPayload<{
    include: { createdBy: { select: { displayName: true } } };
  }>,
): MediaLinkRow {
  return {
    id: row.id,
    assetId: row.assetId,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    note: row.note,
    createdAt: row.createdAt,
    createdByName: row.createdBy?.displayName ?? null,
  };
}
