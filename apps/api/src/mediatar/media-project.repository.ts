import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { MediaProjectStatus } from "@acropora/types";

export interface MediaProjectRow {
  id: string;
  code: string;
  title: string;
  status: MediaProjectStatus;
  cutDoneAt: Date | null;
  cutDoneByName: string | null;
  youtubeVideoId: string | null;
  publishedRenderAssetId: string | null;
  archivedAt: Date | null;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const SELECT = {
  id: true,
  code: true,
  title: true,
  status: true,
  cutDoneAt: true,
  youtubeVideoId: true,
  publishedRenderAssetId: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  cutDoneBy: { select: { displayName: true } },
  createdBy: { select: { displayName: true } },
} as const;

type Selected = {
  id: string;
  code: string;
  title: string;
  status: MediaProjectStatus;
  cutDoneAt: Date | null;
  youtubeVideoId: string | null;
  publishedRenderAssetId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  cutDoneBy: { displayName: string } | null;
  createdBy: { displayName: string } | null;
};

const rowOf = (r: Selected): MediaProjectRow => ({
  id: r.id,
  code: r.code,
  title: r.title,
  status: r.status,
  cutDoneAt: r.cutDoneAt,
  cutDoneByName: r.cutDoneBy?.displayName ?? null,
  youtubeVideoId: r.youtubeVideoId,
  publishedRenderAssetId: r.publishedRenderAssetId,
  archivedAt: r.archivedAt,
  createdByName: r.createdBy?.displayName ?? null,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

/** The audit action of a folder the OS made on the NAS (card ac6f3a34, barracuda 69542): a write to another system, so it is traced. */
export const MEDIA_NAS_FOLDER_AUDIT_ACTION = "MEDIATAR_NAS_FOLDER";

/** THE VIDEO PROJECTS (task mediatar-projektek-s1). Only the OS's own rows: nothing here touches the NAS or the library. */
@Injectable()
export class MediaProjectRepository {
  /** Who made which folders of a project on the NAS (the paths relative to the projects root). Written only when something was made. */
  async recordNasFolder(
    userId: string,
    projectId: string,
    code: string,
    made: readonly string[],
  ): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId,
        action: MEDIA_NAS_FOLDER_AUDIT_ACTION,
        entityType: "MediaProject",
        entityId: projectId,
        metadata: { code, made: [...made] },
      },
    });
  }

  /** The active projects, the newest first; with `archived` only the archived ones. */
  async list(archived = false): Promise<MediaProjectRow[]> {
    const rows = await prisma.mediaProject.findMany({
      where: { archivedAt: archived ? { not: null } : null },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: SELECT,
    });
    return rows.map(rowOf);
  }

  async find(id: string): Promise<MediaProjectRow | null> {
    const r = await prisma.mediaProject.findUnique({
      where: { id },
      select: SELECT,
    });
    return r ? rowOf(r) : null;
  }

  async findByCode(code: string): Promise<MediaProjectRow | null> {
    const r = await prisma.mediaProject.findUnique({
      where: { code },
      select: SELECT,
    });
    return r ? rowOf(r) : null;
  }

  /** A code taken between the check and the write is the database's refusal: `null` here, never a second row. */
  async create(input: {
    code: string;
    title: string;
    createdById: string;
  }): Promise<MediaProjectRow | null> {
    try {
      return rowOf(
        await prisma.mediaProject.create({
          data: {
            code: input.code,
            title: input.title,
            createdById: input.createdById,
          },
          select: SELECT,
        }),
      );
    } catch (error) {
      if (codeOf(error) === "P2002") return null;
      throw error;
    }
  }

  /**
   * The fields given, nothing else; the code is never among them. `cutDone: true` sets the time and the person only where it is not set
   * yet (the first one stays), `false` clears both. `archived` works the same way on the time of archiving (the first time stays, `false`
   * clears it). Null: there is no such project.
   */
  async update(
    id: string,
    input: {
      title?: string;
      status?: MediaProjectStatus;
      cutDone?: boolean;
      youtubeVideoId?: string | null;
      publishedRenderAssetId?: string | null;
      archived?: boolean;
    },
    userId: string,
  ): Promise<MediaProjectRow | null> {
    try {
      return await prisma.$transaction(async (tx) => {
        // the first "done" stays: only a row with no time yet is set (one statement, so two people at once cannot both write it)
        if (input.cutDone === true)
          await tx.mediaProject.updateMany({
            where: { id, cutDoneAt: null },
            data: { cutDoneAt: new Date(), cutDoneById: userId },
          });
        // the same for the archiving: only a project that is not archived yet gets the time, so the first time stays
        if (input.archived === true)
          await tx.mediaProject.updateMany({
            where: { id, archivedAt: null },
            data: { archivedAt: new Date() },
          });
        return rowOf(
          await tx.mediaProject.update({
            where: { id },
            data: {
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.status === undefined ? {} : { status: input.status }),
              ...(input.youtubeVideoId === undefined
                ? {}
                : { youtubeVideoId: input.youtubeVideoId }),
              ...(input.publishedRenderAssetId === undefined
                ? {}
                : { publishedRenderAssetId: input.publishedRenderAssetId }),
              ...(input.cutDone === false
                ? { cutDoneAt: null, cutDoneById: null }
                : {}),
              ...(input.archived === false ? { archivedAt: null } : {}),
            },
            select: SELECT,
          }),
        );
      });
    } catch (error) {
      // there is no such project (the update's refusal)
      if (codeOf(error) === "P2025") return null;
      throw error;
    }
  }
}

const codeOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
