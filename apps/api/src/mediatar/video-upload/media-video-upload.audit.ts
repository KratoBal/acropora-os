import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

import { MEDIA_UPLOAD_AUDIT_ACTION } from "../upload/media-upload.repository.js";

export interface VideoAuditDetail {
  assetId: string;
  status: "created" | "duplicate";
  album: "added" | "already" | "failed";
  fileName: string;
  bytes: number;
  extension: string;
  /** Why the album step failed, when `album` is `failed`. */
  reason?: string;
}

/**
 * WHO UPLOADED WHICH VIDEO (the picture route's `MEDIATAR_UPLOAD` row, same action, `kind: "video"`): written when the video reached the library, also
 * when the album step failed (`album: "failed"`, the same orphan record as a picture's): the pair person-and-asset a deletion request is answered from
 * is kept either way. The person's file name is never in it, only the generated one.
 */
export abstract class MediaVideoUploadAudit {
  abstract record(userId: string, detail: VideoAuditDetail): Promise<void>;
}

@Injectable()
export class PrismaMediaVideoUploadAudit extends MediaVideoUploadAudit {
  async record(userId: string, detail: VideoAuditDetail): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId,
        action: MEDIA_UPLOAD_AUDIT_ACTION,
        entityType: "ImmichAsset",
        entityId: detail.assetId,
        metadata: {
          kind: "video",
          status: detail.status,
          album: detail.album,
          ...(detail.reason ? { reason: detail.reason } : {}),
          fileName: detail.fileName,
          bytes: detail.bytes,
          extension: detail.extension,
        },
      },
    });
  }
}
