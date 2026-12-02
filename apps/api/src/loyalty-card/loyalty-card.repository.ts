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
   * A MERGED GUEST'S LINK MOVES TO THE REGISTERED CUSTOMER (commerce #925, card e295215d): the row of this OS customer that points at the
   * guest now points at the registered customer. ONE conditional update, so a second caller (or a second process) finds the row already
   * moved: `stale`. If another OS customer already owns the registered customer (`@@unique(system, externalId)`), nothing moves: `taken`.
   */
  async relinkMedusaCustomer(
    customerId: string,
    from: string,
    to: string,
  ): Promise<
    | { status: "moved" }
    | { status: "stale" }
    | { status: "taken"; owner: string | null }
  > {
    try {
      const moved = await this.database.customerExternalAccount.updateMany({
        where: { customerId, system: "MEDUSA", externalId: from },
        data: { externalId: to },
      });
      return moved.count === 1 ? { status: "moved" } : { status: "stale" };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        return { status: "taken", owner: await this.customerOfMedusa(to) };
      throw error;
    }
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
