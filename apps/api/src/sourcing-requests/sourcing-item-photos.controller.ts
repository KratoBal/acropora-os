import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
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
  type AuthenticatedUser,
  type SourcingItemPhoto,
} from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { DOCUMENT_UPLOAD_LIMITS } from "../documents/document-upload-limits.js";
import { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import type { OwnedDocumentOwner } from "../documents/owned-documents.repository.js";
import { detectUploadedFileKind } from "../service-assets/uploaded-file-type.js";
import { UploadSourcingItemPhotoDto } from "./dto/sourcing-item-photo.dto.js";
import { SourcingRequestsService } from "./sourcing-requests.service.js";

/**
 * THE PHOTOS OF A SOURCING REQUEST'S ITEM (task beszerzes-kep, card 269fab59): what the customer asked for, from the phone's camera or
 * gallery, or from the web. The photo belongs to the ITEM: a customer asks for several things, and a photo shows one of them.
 *
 * The photos themselves are the shared store's (`OwnedDocumentsService`); this controller only answers "is this an item of THIS
 * request, and may the caller touch it", through the sourcing service's door, BEFORE the store is asked. Reads behind `sourcing.view`,
 * writes behind `sourcing.manage`, internal callers only, as every sourcing route.
 */
function owner(itemId: string): OwnedDocumentOwner {
  return { ownerType: "SOURCING_REQUEST_ITEM", ownerId: itemId };
}

@Controller("sourcing-requests")
export class SourcingItemPhotosController {
  constructor(
    private readonly sourcing: SourcingRequestsService,
    private readonly documents: OwnedDocumentsService,
  ) {}

  /** Every item's photos of the request in one list, each with its `itemId` (one call for the detail page, not one per item). */
  @Get(":id/photos")
  @RequirePermissions(PERMISSIONS.SOURCING_VIEW)
  async list(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ items: SourcingItemPhoto[] }> {
    const itemIds = await this.sourcing.photoItems(id, user);
    const photos = await this.documents.listMany(
      "SOURCING_REQUEST_ITEM",
      itemIds,
    );
    return {
      items: photos.map(({ ownerId, ...photo }) => ({
        ...photo,
        itemId: ownerId,
      })),
    };
  }

  @Post(":id/items/:itemId/photos")
  @RequirePermissions(PERMISSIONS.SOURCING_MANAGE)
  @UseInterceptors(
    FilesInterceptor("file", DOCUMENT_UPLOAD_LIMITS.files + 1, {
      storage: memoryStorage(),
      limits: { fileSize: DOCUMENT_UPLOAD_LIMITS.fileSizeBytes },
    }),
  )
  async upload(
    @Param("id") id: string,
    @Param("itemId") itemId: string,
    @Body() input: UploadSourcingItemPhotoDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // the item's door first: an item the caller cannot touch answers 404, not "the file is required"
    await this.sourcing.photoItem(id, itemId, user);
    if (!files?.length)
      throw new BadRequestException("A feltöltendő kép kötelező.");
    if (files.length > DOCUMENT_UPLOAD_LIMITS.files)
      throw new BadRequestException(
        `Egyszerre legfeljebb ${DOCUMENT_UPLOAD_LIMITS.files} kép tölthető fel.`,
      );
    // a photo, not a document: a PDF is refused here, before any of the batch is stored
    for (const file of files) {
      const kind = detectUploadedFileKind(file.mimetype, file.buffer);
      if (kind !== "jpeg" && kind !== "png")
        throw new BadRequestException(
          `Csak JPEG vagy PNG kép csatolható (${file.originalname}).`,
        );
    }
    const created = [];
    for (const file of files)
      created.push(
        await this.documents.upload(
          owner(itemId),
          "PHOTO",
          file,
          user.id,
          input.caption,
        ),
      );
    return created;
  }

  /** The photo, or with `?variant=thumbnail` its small preview. */
  @Get(":id/items/:itemId/photos/:documentId")
  @RequirePermissions(PERMISSIONS.SOURCING_VIEW)
  // no cache: a customer's photo must not stay on a shared machine's disk
  @Header("Cache-Control", "private, no-store")
  async download(
    @Param("id") id: string,
    @Param("itemId") itemId: string,
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("variant") variant?: string,
  ) {
    await this.sourcing.photoItem(id, itemId, user);
    const document = await this.documents.bytes(
      owner(itemId),
      documentId,
      variant,
    );
    return new StreamableFile(document.bytes, {
      type: document.contentType,
      length: document.bytes.length,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(document.fileName)}`,
    });
  }

  @Delete(":id/items/:itemId/photos/:documentId")
  @RequirePermissions(PERMISSIONS.SOURCING_MANAGE)
  async remove(
    @Param("id") id: string,
    @Param("itemId") itemId: string,
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.sourcing.photoItem(id, itemId, user);
    return this.documents.unlink(owner(itemId), documentId);
  }
}
