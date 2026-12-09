import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { MediaUploadResult } from "@acropora/types";

export const MEDIA_UPLOAD_AUDIT_ACTION = "MEDIATAR_UPLOAD";

/**
 * WHO UPLOADED WHAT (card 56d7a410, barracuda 68789): one audit row per picture that reached the library, with the library's id of it.
 * The pair (person, picture) is what a later deletion request is answered from, so it is kept even when the picture was a duplicate.
 */
@Injectable()
export class MediaUploadRepository {
  async record(
    userId: string,
    result: MediaUploadResult,
    bytes: number,
  ): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId,
        action: MEDIA_UPLOAD_AUDIT_ACTION,
        entityType: "ImmichAsset",
        entityId: result.assetId,
        metadata: {
          status: result.status,
          album: result.album,
          kind: result.kind,
          fileName: result.fileName,
          bytes,
          removed: result.removed,
        },
      },
    });
  }

  /**
   * A PICTURE THAT REACHED THE LIBRARY BUT NOT THE ALBUM (barracuda's P3, card 312cc583): the second call failed, so the picture sits in the
   * uploader's own library without an album, where the OS does not look (it reads through the album). The same audit action, so the pair (person,
   * picture) a deletion request is answered from is kept for it too, with `album: "failed"` and the reason. A later upload of the same bytes by the
   * same person comes back as `duplicate`, is put into the album and records a normal row: an orphan is a `failed` row with no later normal row
   * for the same picture.
   */
  async recordOrphan(
    userId: string,
    picture: Pick<
      MediaUploadResult,
      "assetId" | "status" | "kind" | "fileName" | "removed"
    >,
    bytes: number,
    reason: string,
  ): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId,
        action: MEDIA_UPLOAD_AUDIT_ACTION,
        entityType: "ImmichAsset",
        entityId: picture.assetId,
        metadata: {
          status: picture.status,
          album: "failed",
          reason,
          kind: picture.kind,
          fileName: picture.fileName,
          bytes,
          removed: picture.removed,
        },
      },
    });
  }
}
