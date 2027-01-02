import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";
import { catalogSkus } from "../webshop-variant-search.js";

const ENTITY = "WebshopPhoneCart";
const CREATED = "webshop-phone-cart.created";

export type PhoneCartStep =
  | { action: "created"; account: boolean; items: number }
  | { action: "item-added"; variantId: string; quantity: number }
  | { action: "item-changed"; lineId: string; quantity: number }
  | { action: "contact-changed"; email: boolean }
  | { action: "link-sent"; sent: boolean };

/**
 * The carts are the shop's. What the OS keeps is its audit log: who did what on which cart, WITHOUT the customer's name, address
 * or e-mail. The list of the last carts is read from the same rows.
 */
@Injectable()
export class WebshopPhoneCartsRepository {
  readonly catalogSkus = catalogSkus;

  async record(
    userId: string,
    cartId: string,
    { action, ...metadata }: PhoneCartStep,
  ): Promise<void> {
    await prisma.auditLog.create({
      data: {
        userId,
        action: `webshop-phone-cart.${action}`,
        entityType: ENTITY,
        entityId: cartId,
        metadata,
      },
    });
  }

  async lastCreated(
    since: Date,
    take: number,
  ): Promise<{ id: string; createdAt: Date; createdByName: string | null }[]> {
    const rows = await prisma.auditLog.findMany({
      where: {
        entityType: ENTITY,
        action: CREATED,
        createdAt: { gte: since },
      },
      orderBy: { createdAt: "desc" },
      take,
      select: {
        entityId: true,
        createdAt: true,
        user: { select: { displayName: true } },
      },
    });
    return rows.flatMap((row) =>
      row.entityId
        ? [
            {
              id: row.entityId,
              createdAt: row.createdAt,
              createdByName: row.user?.displayName ?? null,
            },
          ]
        : [],
    );
  }

  async names(userIds: string[]): Promise<Map<string, string>> {
    if (!userIds.length) return new Map();
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, displayName: true },
    });
    return new Map(users.map((user) => [user.id, user.displayName]));
  }
}
