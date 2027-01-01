import { Injectable } from "@nestjs/common";
import { prisma, type Prisma } from "@acropora/database";
import type {
  PosReturnLoyaltyIssue,
  PosReturnLoyaltyReason,
  PosReturnLoyaltyState,
} from "@acropora/types";

/** A PENDING credit younger than this is on its way, not stuck: the scheduler comes every ten minutes. */
export const POS_RETURN_CREDIT_STALE_MS = 60 * 60_000;

/** What one try of the credit needs. */
export interface ReturnCredit {
  id: string;
  number: string;
  points: number;
  state: PosReturnLoyaltyState;
  attempts: number;
  /** The account the points were taken from at the sale. */
  medusaCustomerId: string | null;
}

/** THE POINTS OF A RETURN ON THEIR WAY BACK (card 3b24c63d). Every step starts from a state, so two tries at once cannot undo each other. */
@Injectable()
export class PosReturnLoyaltyRepository {
  async find(id: string): Promise<ReturnCredit | null> {
    const row = await prisma.posReturn.findUnique({
      where: { id },
      select: {
        id: true,
        number: true,
        loyaltyPoints: true,
        loyaltyState: true,
        loyaltyAttempts: true,
        salesOrder: {
          select: {
            posLoyaltyRedemption: { select: { medusaCustomerId: true } },
          },
        },
      },
    });
    if (!row?.loyaltyState) return null;
    return {
      id: row.id,
      number: row.number,
      points: row.loyaltyPoints,
      state: row.loyaltyState,
      attempts: row.loyaltyAttempts,
      medusaCustomerId:
        row.salesOrder.posLoyaltyRedemption?.medusaCustomerId ?? null,
    };
  }

  /** The outcome of one try; `false`: the row was not waiting any more. */
  async tried(
    id: string,
    data: Pick<
      Prisma.PosReturnUpdateManyMutationInput,
      | "loyaltyState"
      | "loyaltyReason"
      | "loyaltyEntryId"
      | "loyaltyLastError"
      | "loyaltyAttempts"
    >,
  ): Promise<boolean> {
    const { count } = await prisma.posReturn.updateMany({
      where: { id, loyaltyState: "PENDING" },
      data: { ...data, loyaltyTriedAt: new Date() },
    });
    return count === 1;
  }

  /** The waiting credits nobody tried since `before`, the never tried and the longest waiting first. */
  async pending(before: Date, limit: number): Promise<string[]> {
    const rows = await prisma.posReturn.findMany({
      where: {
        loyaltyState: "PENDING",
        OR: [
          { loyaltyTriedAt: { lte: before } },
          { loyaltyTriedAt: null, createdAt: { lte: before } },
        ],
      },
      orderBy: [
        { loyaltyTriedAt: { sort: "asc", nulls: "first" } },
        { id: "asc" },
      ],
      take: limit,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** What a person has to look at: stopped for good, or waiting for too long. Oldest first. */
  async issues(now: Date, limit = 100): Promise<PosReturnLoyaltyIssue[]> {
    const rows = await prisma.posReturn.findMany({
      where: {
        OR: [
          { loyaltyState: "DIVERGED" },
          {
            loyaltyState: "PENDING",
            occurredAt: {
              lte: new Date(now.getTime() - POS_RETURN_CREDIT_STALE_MS),
            },
          },
        ],
      },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      take: limit,
      select: {
        id: true,
        number: true,
        salesOrderId: true,
        occurredAt: true,
        loyaltyPoints: true,
        loyaltyState: true,
        loyaltyReason: true,
        salesOrder: { select: { orderNumber: true } },
      },
    });
    return rows.map((row) => ({
      returnId: row.id,
      number: row.number,
      saleId: row.salesOrderId,
      orderNumber: row.salesOrder.orderNumber,
      occurredAt: row.occurredAt.toISOString(),
      points: row.loyaltyPoints,
      state: row.loyaltyState as PosReturnLoyaltyIssue["state"],
      reason: row.loyaltyReason as PosReturnLoyaltyReason | null,
    }));
  }

  /**
   * A PERSON'S STEP ON A STOPPED CREDIT, with their name in the audit log, in one transaction: try it again, or close it as settled by
   * hand. `false`: it is not stopped (any more).
   */
  async decide(
    id: string,
    userId: string,
    decision: { to: "PENDING" } | { to: "RESOLVED"; note: string },
  ): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const before = await tx.posReturn.findUnique({
        where: { id },
        select: { loyaltyReason: true, loyaltyPoints: true },
      });
      const { count } = await tx.posReturn.updateMany({
        where: { id, loyaltyState: "DIVERGED" },
        data:
          decision.to === "PENDING"
            ? {
                loyaltyState: "PENDING",
                loyaltyReason: null,
                loyaltyAttempts: 0,
                loyaltyTriedAt: null,
              }
            : { loyaltyState: "RESOLVED" },
      });
      if (count !== 1 || !before) return false;
      await tx.auditLog.create({
        data: {
          action:
            decision.to === "PENDING"
              ? "pos_return_loyalty.retried"
              : "pos_return_loyalty.resolved",
          entityType: "PosReturn",
          entityId: id,
          userId,
          metadata: {
            previousReason: before.loyaltyReason,
            points: before.loyaltyPoints,
            ...(decision.to === "RESOLVED" ? { note: decision.note } : {}),
          },
        },
      });
      return true;
    });
  }
}
