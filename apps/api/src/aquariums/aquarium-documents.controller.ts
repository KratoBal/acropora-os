import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import {
  PERMISSIONS,
  type AquariumDocumentSummary,
  type AuthenticatedUser,
  type OwnedDocumentSummary,
} from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { DOCUMENT_UPLOAD_LIMITS } from "../documents/document-upload-limits.js";
import { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import type { OwnedDocumentOwner } from "../documents/owned-documents.repository.js";
import {
  ReadIcpDocumentDto,
  UpdateAquariumDocumentCaptionDto,
  UploadAquariumDocumentDto,
} from "./aquarium-documents.dto.js";
import {
  ICP_READ_REQUEST_BUDGET_MS,
  ICP_READ_TIMEOUT_MS,
  IcpReportService,
} from "./icp/icp-report.service.js";
import { AquariumsService } from "./aquariums.service.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";

/**
 * THE AQUARIUM'S DOCUMENTS (task t-20261204-dokumodell-tar, step 2, the aquarium slice): the ICP result, the aquarium log, photos.
 *
 * The documents themselves are the shared store's (`OwnedDocumentsService`); this controller only answers "may this caller touch
 * THIS aquarium", through the aquarium's own two doors, BEFORE the store is asked:
 *   read   `AquariumsService.detail`: the internal READ view, partner scope included; a ReefClub-shared aquarium's read is logged
 *          with its purpose, the same as its other reads
 *   write  `AquariumsService.writable`: the internal WRITE view, which never includes a ReefClub aquarium
 * An aquarium the caller cannot see answers 404 on every route, the same as the aquarium itself.
 */
function owner(id: string): OwnedDocumentOwner {
  return { ownerType: "AQUARIUM", ownerId: id };
}

@Controller("aquariums")
export class AquariumDocumentsController {
  constructor(
    private readonly aquariums: AquariumsService,
    private readonly documents: OwnedDocumentsService,
    private readonly icp: IcpReportService,
  ) {}

  /** An ICP_RESULT document also says what became of its reading; the others are as they were. */
  private async withIcp(
    aquariumId: string,
    items: OwnedDocumentSummary[],
  ): Promise<AquariumDocumentSummary[]> {
    const icpIds = items
      .filter((i) => i.role === "ICP_RESULT")
      .map((i) => i.id);
    if (icpIds.length === 0) return items;
    const reads = await this.icp.summaries(aquariumId, icpIds);
    return items.map((item) =>
      item.role === "ICP_RESULT"
        ? { ...item, icpRead: reads.get(item.id) ?? null }
        : item,
    );
  }

  @Get(":id/documents")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  async list(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.aquariums.detail(id, user, "dokumentumok");
    return {
      items: await this.withIcp(id, await this.documents.list(owner(id))),
    };
  }

  @Post(":id/documents")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  @UseInterceptors(
    FilesInterceptor("file", DOCUMENT_UPLOAD_LIMITS.files + 1, {
      storage: memoryStorage(),
      limits: { fileSize: DOCUMENT_UPLOAD_LIMITS.fileSizeBytes },
    }),
  )
  async upload(
    @Param("id") id: string,
    @Body() input: UploadAquariumDocumentDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // the aquarium's door first: an aquarium the caller cannot write answers 404, not "the file is required" (the ReefClub sweep)
    await this.aquariums.writable(id, user);
    if (!files?.length)
      throw new BadRequestException("A feltöltendő fájl kötelező.");
    if (files.length > DOCUMENT_UPLOAD_LIMITS.files)
      throw new BadRequestException(
        `Egyszerre legfeljebb ${DOCUMENT_UPLOAD_LIMITS.files} fájl tölthető fel.`,
      );
    const created: AquariumDocumentSummary[] = [];
    const deadline = Date.now() + ICP_READ_REQUEST_BUDGET_MS;
    for (const file of files) {
      const document = await this.documents.upload(
        owner(id),
        input.role,
        file,
        user.id,
        input.caption,
      );
      created.push(
        input.role === "ICP_RESULT" &&
          document.contentType === "application/pdf"
          ? {
              ...document,
              icpRead: await this.readIcp(
                id,
                document.id,
                file.buffer,
                Math.min(ICP_READ_TIMEOUT_MS, deadline - Date.now()),
              ),
            }
          : document,
      );
    }
    return created;
  }

  /**
   * THE READING NEVER FAILS THE UPLOAD: the file is already stored, and whatever goes wrong in the reading is the document's recorded
   * state (`IcpDocumentRead`), not the caller's error.
   */
  private async readIcp(
    aquariumId: string,
    documentId: string,
    bytes: Uint8Array,
    timeoutMs: number,
  ) {
    try {
      return await this.icp.readDocument(aquariumId, documentId, bytes, {
        timeoutMs,
      });
    } catch {
      return null;
    }
  }

  /**
   * READ AGAIN (card 8c0f2138): the "Újra" button of an unreadable document, and the one-off reading of a document uploaded before
   * the reader existed. Idempotent: the same report is replaced, never doubled.
   */
  @Post(":id/documents/:documentId/icp-read")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  async readAgain(
    @Param("id") id: string,
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() input?: ReadIcpDocumentDto,
  ) {
    await this.aquariums.writable(id, user);
    const document = (await this.documents.list(owner(id))).find(
      (item) => item.id === documentId,
    );
    if (!document || document.role !== "ICP_RESULT")
      throw new NotFoundException("Az ICP-dokumentum nem található.");
    if (document.contentType !== "application/pdf")
      throw new BadRequestException("Csak PDF olvasható ki.");
    const stored = await this.documents.bytes(owner(id), documentId);
    return this.icp.readDocument(id, documentId, stored.bytes, {
      sampledAt: input?.sampledAt ?? undefined,
    });
  }

  @Get(":id/documents/:documentId")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  // the same decision as the service-job attachments: no cache, a customer's file must not stay on a shared machine's disk
  @Header("Cache-Control", "private, no-store")
  async download(
    @Param("id") id: string,
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("variant") variant?: string,
  ) {
    await this.aquariums.detail(id, user, "dokumentum");
    const document = await this.documents.bytes(owner(id), documentId, variant);
    return new StreamableFile(document.bytes, {
      type: document.contentType,
      length: document.bytes.length,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(document.fileName)}`,
    });
  }

  @Patch(":id/documents/:documentId")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  async setCaption(
    @Param("id") id: string,
    @Param("documentId") documentId: string,
    @Body() input: UpdateAquariumDocumentCaptionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.aquariums.writable(id, user);
    return this.documents.setCaption(owner(id), documentId, input.caption);
  }

  @Delete(":id/documents/:documentId")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  async remove(
    @Param("id") id: string,
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.aquariums.writable(id, user);
    requireInternalWriter(user, "Csatolmány törlése");
    // the ICP values and the read record go with the link, in the same transaction (no report is left behind by a deleted document)
    return this.documents.unlink(owner(id), documentId, (tx) =>
      this.icp.forget(tx, id, documentId),
    );
  }
}
