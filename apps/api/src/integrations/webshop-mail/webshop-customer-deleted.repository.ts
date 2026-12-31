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
 *
 * ONLY A PERSON'S CONSENTS GO OFF (barracuda 76187): a key may sit on a COMPANY partner (bound before #3591); a private customer's account
 * deletion does not withdraw the company's marketing consent. The key comes off either way, and the audit row says which it was.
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
      const partner = await tx.customer.findUnique({
        where: { id: reference.entityId },
        select: { type: true },
      });
      const marketingOff = partner?.type === "PERSON";
      if (marketingOff)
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
          metadata: { medusaCustomerId, marketingOff },
        },
      });
      return reference.entityId;
    });
  }
}
