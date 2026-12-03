import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";

import { isPrismaErrorCode } from "../common/prisma-error.util.js";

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

  /**
   * THE CARD MAILS (first requests) the sender accepted in `[from, before)`, oldest first: who got one, at which address and when. Only
   * a customer that still exists and is not archived (a merged customer's card is the survivor's).
   */
  async cardMailsSent(
    from: Date | null,
    before: Date,
  ): Promise<
    {
      customerId: string;
      email: string;
      sentAt: Date;
      customerNumber: string;
      displayName: string;
    }[]
  > {
    const rows = await this.database.loyaltyCardRequest.findMany({
      where: {
        kind: "REQUEST",
        sentAt: { ...(from ? { gte: from } : {}), lt: before, not: null },
        customer: { archivedAt: null },
      },
      orderBy: [{ sentAt: "asc" }, { id: "asc" }],
      select: {
        customerId: true,
        email: true,
        sentAt: true,
        customer: { select: { customerNumber: true, displayName: true } },
      },
    });
    return rows.map((row) => ({
      customerId: row.customerId,
      email: row.email,
      sentAt: row.sentAt as Date,
      customerNumber: row.customer.customerNumber,
      displayName: row.customer.displayName,
    }));
  }

  /** Of these customers: those with a device registered for the Apple pass (they hold the pass that updates). */
  async customersWithRegisteredDevice(
    customerIds: readonly string[],
  ): Promise<Set<string>> {
    if (customerIds.length === 0) return new Set();
    const rows = await this.database.appleWalletRegistration.findMany({
      where: { customerId: { in: [...customerIds] } },
      distinct: ["customerId"],
      select: { customerId: true },
    });
    return new Set(rows.map((row) => row.customerId));
  }

  /** Of these customers: those who got a card mail of this kind accepted at or after `at` (`REQUEST`, or the re-sent `WALLET_REFRESH`). */
  async customersMailedAtOrAfter(
    customerIds: readonly string[],
    at: Date,
    kind: "REQUEST" | "WALLET_REFRESH",
  ): Promise<Set<string>> {
    if (customerIds.length === 0) return new Set();
    const rows = await this.database.loyaltyCardRequest.findMany({
      where: {
        customerId: { in: [...customerIds] },
        kind,
        sentAt: { gte: at },
      },
      distinct: ["customerId"],
      select: { customerId: true },
    });
    return new Set(rows.map((row) => row.customerId));
  }

  /** Of these customers: those the re-sent mail already reached, at any time. */
  async customersRefreshed(
    customerIds: readonly string[],
  ): Promise<Set<string>> {
    if (customerIds.length === 0) return new Set();
    const rows = await this.database.loyaltyCardRequest.findMany({
      where: {
        customerId: { in: [...customerIds] },
        kind: "WALLET_REFRESH",
        sentAt: { not: null },
      },
      distinct: ["customerId"],
      select: { customerId: true },
    });
    return new Set(rows.map((row) => row.customerId));
  }

  /**
   * THE RE-SENT CARD MAILS BY STATE (the fleet's health view): `sent` (the sender accepted), `pending` (reserved, not done, the claim still
   * holds), `unconfirmed` (reserved, no `sentAt`, the claim expired: not known for sure whether it went out), and `oldestOpenAt`: the
   * time of the oldest row that is still open (no `sentAt`, pending or unconfirmed), or null. It is the row's LATEST claim (a takeover
   * renews it), so it tells how long ago the last attempt on the oldest open row was, which is what a monitor needs in hours.
   */
  async refreshMailStates(staleBefore: Date): Promise<{
    sent: number;
    pending: number;
    unconfirmed: number;
    oldestOpenAt: Date | null;
  }> {
    const [sent, pending, unconfirmed, oldest] = await Promise.all([
      this.database.loyaltyCardRequest.count({
        where: { kind: "WALLET_REFRESH", sentAt: { not: null } },
      }),
      this.database.loyaltyCardRequest.count({
        where: {
          kind: "WALLET_REFRESH",
          sentAt: null,
          requestedAt: { gte: staleBefore },
        },
      }),
      this.database.loyaltyCardRequest.count({
        where: {
          kind: "WALLET_REFRESH",
          sentAt: null,
          requestedAt: { lt: staleBefore },
        },
      }),
      this.database.loyaltyCardRequest.aggregate({
        where: { kind: "WALLET_REFRESH", sentAt: null },
        _min: { requestedAt: true },
      }),
    ]);
    return {
      sent,
      pending,
      unconfirmed,
      oldestOpenAt: oldest._min.requestedAt,
    };
  }

  /**
   * THE RE-SEND'S RESERVATION, ATOMIC PER CUSTOMER (barracuda, #3194). A customer has at most ONE re-send row (a partial unique index on
   * `customerId` where `kind = WALLET_REFRESH`), so the row IS the reservation: a send that gets it owns the customer's mail, one that
   * does not leaves the customer to whoever has it. Two sends at once, or a send retried after a time-out, therefore cannot both mail
   * the same customer. A row without `sentAt` (a failed mail, or a send that died) is taken over only after its claim expired
   * (`requestedAt` older than `staleBefore`), by ONE conditional update, so two takers cannot both win it either. `null`: not yours.
   */
  async claimRefresh(input: {
    customerId: string;
    email: string;
    requestedById: string;
    staleBefore: Date;
  }): Promise<{ id: string } | null> {
    const { staleBefore, ...data } = input;
    try {
      return await this.database.loyaltyCardRequest.create({
        data: { ...data, kind: "WALLET_REFRESH" },
        select: { id: true },
      });
    } catch (error) {
      if (!isPrismaErrorCode(error, "P2002")) throw error;
    }
    const existing = await this.database.loyaltyCardRequest.findFirst({
      where: { customerId: input.customerId, kind: "WALLET_REFRESH" },
      select: { id: true },
    });
    if (!existing) return null;
    const taken = await this.database.loyaltyCardRequest.updateMany({
      where: {
        id: existing.id,
        sentAt: null,
        requestedAt: { lt: staleBefore },
      },
      data: {
        requestedAt: new Date(),
        requestedById: input.requestedById,
        email: input.email,
      },
    });
    return taken.count === 1 ? { id: existing.id } : null;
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
