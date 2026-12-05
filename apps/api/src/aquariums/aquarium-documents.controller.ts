import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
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
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { DOCUMENT_UPLOAD_LIMITS } from "../documents/document-upload-limits.js";
import { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import type { OwnedDocumentOwner } from "../documents/owned-documents.repository.js";
import {
  UpdateAquariumDocumentCaptionDto,
  UploadAquariumDocumentDto,
} from "./aquarium-documents.dto.js";
import { AquariumsService } from "./aquariums.service.js";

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
  ) {}

  @Get(":id/documents")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  async list(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.aquariums.detail(id, user, "dokumentumok");
    return { items: await this.documents.list(owner(id)) };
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
    const created = [];
    for (const file of files)
      created.push(
        await this.documents.upload(
          owner(id),
          input.role,
          file,
          user.id,
          input.caption,
        ),
      );
    return created;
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
    return this.documents.unlink(owner(id), documentId);
  }
}
