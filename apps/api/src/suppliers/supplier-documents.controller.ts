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
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { partnerScopeOf } from "../auth/partner-scope.util.js";
import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { DOCUMENT_UPLOAD_LIMITS } from "../documents/document-upload-limits.js";
import { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import type { OwnedDocumentOwner } from "../documents/owned-documents.repository.js";
import {
  UpdateSupplierDocumentCaptionDto,
  UploadSupplierDocumentDto,
} from "./supplier-documents.dto.js";
import { SuppliersService } from "./suppliers.service.js";

/**
 * THE SUPPLIER'S DOCUMENTS (task t-20261204-dokumodell-tar, step 2, the supplier slice): its contract, its price list, other files.
 *
 * The documents themselves are the shared store's (`OwnedDocumentsService`); this controller only answers "may this caller touch THIS
 * supplier", through the supplier's own door, BEFORE the store is asked. THE DOCUMENTS ARE INTERNAL: a partner-bound account (a customer's
 * or a supplier's own user) gets 404 on every route, the same as an unknown supplier, because a contract and a price list are ours, not the
 * partner's, and answering 403 would confirm that the supplier has any. The `PARTNERS_*` permission decides who inside may read and write,
 * the same as the supplier's other data.
 */
function owner(id: string): OwnedDocumentOwner {
  return { ownerType: "SUPPLIER", ownerId: id };
}

@Controller("suppliers")
export class SupplierDocumentsController {
  constructor(
    private readonly suppliers: SuppliersService,
    private readonly documents: OwnedDocumentsService,
  ) {}

  /** The one door every route goes through: internal callers only, and an existing supplier. */
  private async door(id: string, user: AuthenticatedUser): Promise<void> {
    const scope = partnerScopeOf(user);
    if (scope.kind !== "internal")
      throw new NotFoundException("A beszállító nem található.");
    await this.suppliers.detail(id, scope);
  }

  @Get(":id/documents")
  @RequirePermissions(PERMISSIONS.PARTNERS_VIEW)
  async list(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.door(id, user);
    return { items: await this.documents.list(owner(id)) };
  }

  @Post(":id/documents")
  @RequirePermissions(PERMISSIONS.PARTNERS_MANAGE)
  @UseInterceptors(
    FilesInterceptor("file", DOCUMENT_UPLOAD_LIMITS.files + 1, {
      storage: memoryStorage(),
      limits: { fileSize: DOCUMENT_UPLOAD_LIMITS.fileSizeBytes },
    }),
  )
  async upload(
    @Param("id") id: string,
    @Body() input: UploadSupplierDocumentDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // the supplier's door first: a supplier the caller cannot touch answers 404, not "the file is required"
    await this.door(id, user);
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
  @RequirePermissions(PERMISSIONS.PARTNERS_VIEW)
  // no cache: a contract must not stay on a shared machine's disk
  @Header("Cache-Control", "private, no-store")
  async download(
    @Param("id") id: string,
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("variant") variant?: string,
  ) {
    await this.door(id, user);
    const document = await this.documents.bytes(owner(id), documentId, variant);
    return new StreamableFile(document.bytes, {
      type: document.contentType,
      length: document.bytes.length,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(document.fileName)}`,
    });
  }

  @Patch(":id/documents/:documentId")
  @RequirePermissions(PERMISSIONS.PARTNERS_MANAGE)
  async setCaption(
    @Param("id") id: string,
    @Param("documentId") documentId: string,
    @Body() input: UpdateSupplierDocumentCaptionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.door(id, user);
    return this.documents.setCaption(owner(id), documentId, input.caption);
  }

  @Delete(":id/documents/:documentId")
  @RequirePermissions(PERMISSIONS.PARTNERS_MANAGE)
  async remove(
    @Param("id") id: string,
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.door(id, user);
    return this.documents.unlink(owner(id), documentId);
  }
}
