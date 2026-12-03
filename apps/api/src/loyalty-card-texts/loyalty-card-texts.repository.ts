import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/** The stored overrides of the loyalty card's wording: one row per text (`LoyaltyCardText`). */
@Injectable()
export class LoyaltyCardTextsRepository {
  private readonly database = prisma;

  async all(): Promise<Array<{ key: string; hu: string }>> {
    return this.database.loyaltyCardText.findMany({
      select: { key: true, hu: true },
    });
  }

  /** One override, written with its audit row in one transaction. */
  async set(key: string, hu: string, userId: string | null): Promise<void> {
    await this.database.$transaction(async (tx) => {
      await tx.loyaltyCardText.upsert({
        where: { key },
        create: { key, hu, updatedById: userId },
        update: { hu, updatedById: userId },
      });
      await tx.auditLog.create({
        data: {
          action: "loyalty_card_text.changed",
          entityType: "LoyaltyCardText",
          entityId: key,
          userId,
          metadata: { key },
        },
      });
    });
  }

  /** Back to the default: the row goes (a missing row is already the default, and leaves no audit row). */
  async remove(key: string, userId: string | null): Promise<void> {
    await this.database.$transaction(async (tx) => {
      const { count } = await tx.loyaltyCardText.deleteMany({ where: { key } });
      if (count === 0) return;
      await tx.auditLog.create({
        data: {
          action: "loyalty_card_text.reset",
          entityType: "LoyaltyCardText",
          entityId: key,
          userId,
          metadata: { key },
        },
      });
    });
  }
}
