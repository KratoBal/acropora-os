import { Injectable } from "@nestjs/common";
import { prisma, Repository } from "@acropora/database";

import {
  mailRequestDecision,
  type MailRequestDecision,
  type MailRequestState,
} from "./webshop-invoice.rules.js";

const DAY_MS = 24 * 60 * 60_000;

export type MailClaim =
  | Exclude<MailRequestDecision, { kind: "send" }>
  | { kind: "send"; id: string; alreadySent: readonly string[] };

@Injectable()
export class WebshopInvoiceMailRepository extends Repository {
  constructor() {
    super(prisma);
  }

  /** Decides and records the request under the order's lock: of two at once, one sends. */
  claim(orderId: string, now: Date): Promise<MailClaim> {
    return this.database.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`webshop-invoice-mail:${orderId}`}))`;
      const past = await tx.webshopInvoiceMailRequest.findMany({
        where: {
          orderId,
          createdAt: { gte: new Date(now.getTime() - DAY_MS) },
        },
        select: { state: true, sentInvoiceIds: true, createdAt: true },
      });
      const decision = mailRequestDecision(past, now);
      if (decision.kind !== "send") return decision;
      const { id } = await tx.webshopInvoiceMailRequest.create({
        data: { orderId, state: "SENDING", createdAt: now },
        select: { id: true },
      });
      return { ...decision, id };
    });
  }

  async finish(
    id: string,
    state: MailRequestState,
    sentInvoiceIds: string[],
  ): Promise<void> {
    await this.database.webshopInvoiceMailRequest.update({
      where: { id },
      data: { state, sentInvoiceIds },
    });
  }

  /** A claim that sent nothing and was never tried: it must not count against the order. */
  async release(id: string): Promise<void> {
    await this.database.webshopInvoiceMailRequest.delete({ where: { id } });
  }

  async emailStatusOf(invoiceId: string): Promise<string | null> {
    const row = await this.database.invoice.findUnique({
      where: { id: invoiceId },
      select: { emailStatus: true },
    });
    return row?.emailStatus ?? null;
  }

  /** The system user the sends are written under; `null` when its seed row is missing or switched off. */
  async actor(id: string) {
    const user = await this.database.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        displayName: true,
        role: true,
        isActive: true,
      },
    });
    return user?.isActive ? user : null;
  }
}
