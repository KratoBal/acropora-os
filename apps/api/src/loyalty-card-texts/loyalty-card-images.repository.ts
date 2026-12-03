import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

export interface LoyaltyCardImageMeta {
  slot: string;
  sha256: string;
  updatedAt: Date;
}

export interface LoyaltyCardImageRow extends LoyaltyCardImageMeta {
  contentType: string;
  width: number;
  height: number;
  content: Uint8Array;
}

/** The stored Wallet images of the card (`LoyaltyCardImage`): one row per place, no row = no image. */
@Injectable()
export class LoyaltyCardImagesRepository {
  private readonly database = prisma;

  /** Without the bytes: the page asks only whether there is a picture and which one. */
  async all(): Promise<LoyaltyCardImageMeta[]> {
    return this.database.loyaltyCardImage.findMany({
      select: { slot: true, sha256: true, updatedAt: true },
    });
  }

  async get(slot: string): Promise<LoyaltyCardImageRow | null> {
    return this.database.loyaltyCardImage.findUnique({ where: { slot } });
  }

  /** One image, written with its audit row in one transaction. */
  async put(
    row: Omit<LoyaltyCardImageRow, "updatedAt">,
    userId: string | null,
  ): Promise<void> {
    const content = Buffer.from(row.content);
    await this.database.$transaction(async (tx) => {
      await tx.loyaltyCardImage.upsert({
        where: { slot: row.slot },
        create: {
          slot: row.slot,
          contentType: row.contentType,
          width: row.width,
          height: row.height,
          sha256: row.sha256,
          content,
          updatedById: userId,
        },
        update: {
          contentType: row.contentType,
          width: row.width,
          height: row.height,
          sha256: row.sha256,
          content,
          updatedById: userId,
        },
      });
      await tx.auditLog.create({
        data: {
          action: "loyalty_card_image.changed",
          entityType: "LoyaltyCardImage",
          entityId: row.slot,
          userId,
          metadata: { slot: row.slot, sha256: row.sha256 },
        },
      });
    });
  }

  /** No image any more: the row goes (a missing row leaves no audit row). */
  async remove(slot: string, userId: string | null): Promise<void> {
    await this.database.$transaction(async (tx) => {
      const { count } = await tx.loyaltyCardImage.deleteMany({
        where: { slot },
      });
      if (count === 0) return;
      await tx.auditLog.create({
        data: {
          action: "loyalty_card_image.removed",
          entityType: "LoyaltyCardImage",
          entityId: slot,
          userId,
          metadata: { slot },
        },
      });
    });
  }
}
