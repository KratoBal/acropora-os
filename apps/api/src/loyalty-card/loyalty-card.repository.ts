import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";

/** The OS customer as the loyalty card needs it. */
export interface LoyaltyCardCustomer {
  id: string;
  customerNumber: string;
  displayName: string;
  email: string | null;
}

/**
 * THE OS CUSTOMER AND ITS WEBSHOP CUSTOMER (`CustomerExternalAccount`, system MEDUSA): the loyalty points live in the webshop's
 * ledger, keyed by the webshop customer, so the card needs this link (task t-20261202-torzskartya, card e295215d).
 */
@Injectable()
export class LoyaltyCardRepository {
  private readonly database = prisma;

  customer(id: string): Promise<LoyaltyCardCustomer | null> {
    return this.database.customer.findUnique({
      where: { id },
      select: {
        id: true,
        customerNumber: true,
        displayName: true,
        email: true,
      },
    });
  }

  /** The customer asked for the card: who recorded it, when, to which address. Every request is its own row. */
  recordRequest(input: {
    customerId: string;
    email: string;
    requestedById: string;
  }): Promise<{ id: string; requestedAt: Date }> {
    return this.database.loyaltyCardRequest.create({
      data: input,
      select: { id: true, requestedAt: true },
    });
  }

  async setRequestMedusaCustomer(
    requestId: string,
    medusaCustomerId: string,
  ): Promise<void> {
    await this.database.loyaltyCardRequest.update({
      where: { id: requestId },
      data: { medusaCustomerId },
    });
  }

  /** The card mail went out: the time the sender accepted it. */
  async markRequestSent(requestId: string): Promise<Date> {
    const row = await this.database.loyaltyCardRequest.update({
      where: { id: requestId },
      data: { sentAt: new Date() },
      select: { sentAt: true },
    });
    return row.sentAt as Date;
  }

  /** The webshop customer this OS customer is already linked to, or `null`. */
  async linkedMedusaCustomer(customerId: string): Promise<string | null> {
    const row = await this.database.customerExternalAccount.findFirst({
      where: { customerId, system: "MEDUSA" },
      orderBy: { createdAt: "asc" },
      select: { externalId: true },
    });
    return row?.externalId ?? null;
  }

  /** The OS customer a webshop customer is linked to, or `null`. */
  async customerOfMedusa(medusaCustomerId: string): Promise<string | null> {
    const row = await this.database.customerExternalAccount.findUnique({
      where: {
        system_externalId: { system: "MEDUSA", externalId: medusaCustomerId },
      },
      select: { customerId: true },
    });
    return row?.customerId ?? null;
  }

  /**
   * Stores the link. If the same webshop customer was linked in the meantime (two clicks), the stored owner is returned: the
   * caller decides whether it is the same OS customer.
   */
  async link(customerId: string, medusaCustomerId: string): Promise<string> {
    try {
      await this.database.customerExternalAccount.create({
        data: { customerId, system: "MEDUSA", externalId: medusaCustomerId },
      });
      return customerId;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const owner = await this.customerOfMedusa(medusaCustomerId);
        if (owner) return owner;
      }
      throw error;
    }
  }
}
