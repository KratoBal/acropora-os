import {
  BadRequestException,
  Body,
  ConflictException,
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
  UpdateCustomerDocumentCaptionDto,
  UploadCustomerDocumentDto,
} from "./customer-documents.dto.js";
import { CustomersService } from "./customers.service.js";

/**
 * THE PARTNER'S DOCUMENTS (task t-20261204-dokumodell-tar, step 2, the partner slice): its contract and other files. A partner here is the CUSTOMER
 * row, the partner master; the supplier profile has its own routes under `/suppliers/:id/documents`.
 *
 * The documents themselves are the shared store's (`OwnedDocumentsService`); this controller only answers "may this caller touch THIS customer",
 * through the customer's own door, BEFORE the store is asked. THE DOCUMENTS ARE INTERNAL: a partner-bound account (a customer's or a supplier's own
 * user) gets 404 on every route, the same as an unknown customer, because a contract is ours, not the partner's, and answering 403 would confirm that
 * the customer has any. The `CUSTOMERS_*` permission decides who inside may read and write, the same as the customer's other data.
 *
 * A customer row that is only the MIRROR of a supplier profile (`partnerMirror`) takes no new UPLOAD: its page is read-only, the real record is
 * the supplier's page, and a document put here would sit where nobody looks. Everything else stays open (anything already there can still be seen, corrected and removed).
 */
function owner(id: string): OwnedDocumentOwner {
  return { ownerType: "PARTNER", ownerId: id };
}

@Controller("customers")
export class CustomerDocumentsController {
  constructor(
    private readonly customers: CustomersService,
    private readonly documents: OwnedDocumentsService,
  ) {}

  /** The one door every route goes through: internal callers only, and an existing customer. Returns the customer, for the write routes' mirror check. */
  private async door(id: string, user: AuthenticatedUser) {
    if (partnerScopeOf(user).kind !== "internal")
      throw new NotFoundException("A vevő nem található.");
    return this.customers.detail(id);
  }

  /** The write door: the customer's own door, and not a supplier's mirror row. */
  private async writeDoor(id: string, user: AuthenticatedUser): Promise<void> {
    const customer = await this.door(id, user);
    // an archived row (a merged-away partner among them) takes no new document: its documents moved with the merge, and the database refuses the link too
    if (customer.archivedAt)
      throw new ConflictException(
        "Archivált vagy összevont partnerhez nem tölthető fel dokumentum.",
      );
    if (customer.partnerMirror)
      throw new ConflictException(
        "A partner vevő-tükör dokumentumai a partner lapján vannak, ide nem tölthető fel.",
      );
  }

  @Get(":id/documents")
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
  async list(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    await this.door(id, user);
    return { items: await this.documents.list(owner(id)) };
  }

  @Post(":id/documents")
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MANAGE)
  @UseInterceptors(
    FilesInterceptor("file", DOCUMENT_UPLOAD_LIMITS.files + 1, {
      storage: memoryStorage(),
      limits: { fileSize: DOCUMENT_UPLOAD_LIMITS.fileSizeBytes },
    }),
  )
  async upload(
    @Param("id") id: string,
    @Body() input: UploadCustomerDocumentDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // the customer's door first: a customer the caller cannot touch answers 404, not "the file is required"
    await this.writeDoor(id, user);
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
  @RequirePermissions(PERMISSIONS.CUSTOMERS_VIEW)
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
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MANAGE)
  async setCaption(
    @Param("id") id: string,
    @Param("documentId") documentId: string,
    @Body() input: UpdateCustomerDocumentCaptionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.door(id, user);
    return this.documents.setCaption(owner(id), documentId, input.caption);
  }

  @Delete(":id/documents/:documentId")
  @RequirePermissions(PERMISSIONS.CUSTOMERS_MANAGE)
  async remove(
    @Param("id") id: string,
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.door(id, user);
    return this.documents.unlink(owner(id), documentId);
  }
}
