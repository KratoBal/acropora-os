import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/** Amit a Wallet a vevőből olvas: a vevőszám (a vonalkód) és a név; az archivált (összevonásnál megszűnt) vevő nem kap kártyát. */
export interface WalletCustomerRow {
  id: string;
  customerNumber: string;
  displayName: string;
}

/** A vevő a letöltő linkek feloldásához: a link-verzió is vele jön (B56; a visszavonás növeli, a régi verziójú link 404). */
export interface WalletLinkCustomerRow extends WalletCustomerRow {
  walletLinkVersion: number;
}

@Injectable()
export class LoyaltyWalletRepository {
  customer(id: string): Promise<WalletLinkCustomerRow | null> {
    return prisma.customer.findFirst({
      where: { id, archivedAt: null },
      select: {
        id: true,
        customerNumber: true,
        displayName: true,
        walletLinkVersion: true,
      },
    });
  }

  /**
   * A visszavonás: a vevő link-verziója egyet nő (egyetlen UPDATE ... increment, tehát két egyidejű visszavonás két lépést ad, nem egyet),
   * és ugyanabban a tranzakcióban naplóbejegyzés készül arról, ki vonta vissza. Az új verziót adja, vagy null-t, ha nincs ilyen (vagy
   * archivált) vevő.
   */
  bumpLinkVersion(id: string, userId: string): Promise<number | null> {
    return prisma.$transaction(async (tx) => {
      const { count } = await tx.customer.updateMany({
        where: { id, archivedAt: null },
        data: { walletLinkVersion: { increment: 1 } },
      });
      if (count !== 1) return null;
      const row = await tx.customer.findUnique({
        where: { id },
        select: { walletLinkVersion: true },
      });
      const version = row?.walletLinkVersion ?? null;
      await tx.auditLog.create({
        data: {
          action: "loyalty_wallet.links.revoked",
          entityType: "Customer",
          entityId: id,
          userId,
          metadata: { walletLinkVersion: version },
        },
      });
      return version;
    });
  }
}
