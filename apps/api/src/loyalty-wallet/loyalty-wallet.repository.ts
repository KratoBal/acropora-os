import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/** Amit a Wallet a vevőből olvas: a vevőszám (a vonalkód) és a név; az archivált (összevonásnál megszűnt) vevő nem kap kártyát. */
export interface WalletCustomerRow {
  id: string;
  customerNumber: string;
  displayName: string;
}

@Injectable()
export class LoyaltyWalletRepository {
  customer(id: string): Promise<WalletCustomerRow | null> {
    return prisma.customer.findFirst({
      where: { id, archivedAt: null },
      select: { id: true, customerNumber: true, displayName: true },
    });
  }
}
