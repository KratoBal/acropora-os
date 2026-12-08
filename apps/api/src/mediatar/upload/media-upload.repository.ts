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
}
