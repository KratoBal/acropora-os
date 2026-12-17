import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/** The webshop customer's key on an OS partner (the same as `webshop-orders.repository.ts`). */
const CUSTOMER_REFERENCE = {
  system: "MEDUSA",
  entityType: "Customer",
} as const;

/**
 * THE WEBSHOP CUSTOMER DELETED THEIR ACCOUNT (acrobot 76152, decision A; commerce #1153): the OS partner the key points to STAYS (its issued
 * invoices are kept 8 years), but it is no longer the webshop account's: the key comes off, the marketing consents go off, and an audit row
 * says when and which webshop customer. One transaction; a key that is not here (never invoiced, or told twice) changes nothing.
 */
@Injectable()
export class WebshopCustomerDeletedRepository {
  async markDeleted(medusaCustomerId: string): Promise<string | null> {
    return prisma.$transaction(async (tx) => {
      const reference = await tx.externalReference.findUnique({
        where: {
          system_entityType_externalId: {
            ...CUSTOMER_REFERENCE,
            externalId: medusaCustomerId,
          },
        },
        select: { id: true, entityId: true },
      });
      if (!reference) return null;
      await tx.externalReference.delete({ where: { id: reference.id } });
      await tx.customer.update({
        where: { id: reference.entityId },
        data: { marketingEmailConsent: false, marketingSmsConsent: false },
      });
      await tx.auditLog.create({
        data: {
          userId: null,
          action: "customer.webshop_account_deleted",
          entityType: "Customer",
          entityId: reference.entityId,
          metadata: { medusaCustomerId },
        },
      });
      return reference.entityId;
    });
  }
}
