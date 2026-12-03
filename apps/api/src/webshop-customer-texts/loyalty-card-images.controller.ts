import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Put,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  isLoyaltyCardImageSlot,
  PERMISSIONS,
  type AuthenticatedUser,
  type LoyaltyCardImageSlot,
} from "@acropora/types";
import { memoryStorage } from "multer";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import {
  LOYALTY_CARD_IMAGE_MAX_BYTES,
  LoyaltyCardImagesService,
} from "../loyalty-card-texts/loyalty-card-images.service.js";
import {
  CUSTOMER_TEXTS_ENVIRONMENT,
  loyaltyCardTextsAvailable,
} from "./webshop-customer-texts.service.js";

/**
 * THE CARD'S WALLET IMAGES ON THE CUSTOMER TEXTS PAGE (card 55864e4c; acrobot 65186): list, replace, remove, and the content for the page's
 * preview (authenticated: the public address Google reads is a separate, hash-versioned one). They live in the OS's own database, so
 * they are available where the loyalty card's texts are (`LOYALTY_CARD=on`, or the webshop texts' switch where that is on; acrobot
 * 65406), with the same right (`SETTINGS_MANAGE`): where neither is, these are 404.
 */
@Controller("webshop-customer-texts/images")
export class LoyaltyCardImagesController {
  constructor(
    private readonly images: LoyaltyCardImagesService,
    @Inject(CUSTOMER_TEXTS_ENVIRONMENT)
    private readonly environment: Record<string, string | undefined>,
  ) {}

  private requireAllowed() {
    if (!loyaltyCardTextsAvailable(this.environment))
      throw new NotFoundException();
  }

  private slotOf(slot: string): LoyaltyCardImageSlot {
    if (!isLoyaltyCardImageSlot(slot))
      throw new NotFoundException("Nincs ilyen képhely.");
    return slot;
  }

  @Get()
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  list() {
    this.requireAllowed();
    return this.images.list();
  }

  @Put(":slot")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @UseInterceptors(
    FileInterceptor("file", {
      storage: memoryStorage(),
      // the limit stands at the upload too: without it a huge file would first fill the memory
      limits: { fileSize: LOYALTY_CARD_IMAGE_MAX_BYTES, files: 1 },
    }),
  )
  upload(
    @Param("slot") slot: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    this.requireAllowed();
    const place = this.slotOf(slot);
    if (!file) throw new BadRequestException("A feltöltendő kép kötelező.");
    return this.images.upload(place, file.buffer, user.id);
  }

  @Delete(":slot")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  remove(@Param("slot") slot: string, @CurrentUser() user: AuthenticatedUser) {
    this.requireAllowed();
    return this.images.remove(this.slotOf(slot), user.id);
  }

  @Get(":slot/content")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  @Header("Cache-Control", "private, no-cache")
  async content(@Param("slot") slot: string) {
    this.requireAllowed();
    const image = await this.images.content(this.slotOf(slot));
    if (!image) throw new NotFoundException("Nincs kép ezen a helyen.");
    return new StreamableFile(Buffer.from(image.bytes), {
      type: image.contentType,
      length: image.bytes.byteLength,
    });
  }
}
