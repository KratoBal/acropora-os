import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

import type { WalletCustomerRow } from "./loyalty-wallet.repository.js";

/** What the Apple web service stores and reads (card ec749b25): the devices that added a customer's pass. */
export interface AppleRegistrationStore {
  /** The active customer whose pass carries this serial (the customer number), or null (unknown or archived). */
  customerBySerial(serial: string): Promise<WalletCustomerRow | null>;
  /** The active customers whose pass this device added: the passes the Wallet on it asks about. */
  customersOfDevice(
    deviceLibraryIdentifier: string,
  ): Promise<WalletCustomerRow[]>;
  /**
   * `created`: the device was new; an existing device keeps its row and takes the new push token. Past `keep` devices on the pass the
   * oldest registrations go (`evicted`, their number; APPLE_DEVICES_PER_PASS says why the oldest).
   */
  register(
    customerId: string,
    deviceLibraryIdentifier: string,
    pushToken: string,
    keep: number,
  ): Promise<{ created: boolean; evicted: number }>;
  /** Removes one device from one pass; true if there was such a registration. */
  unregister(
    customerId: string,
    deviceLibraryIdentifier: string,
  ): Promise<boolean>;
}

/** What the APNs push reads and cleans (card ec749b25, the push PR): every device token once, and a dead token's rows. */
export interface ApplePushTokenStore {
  /** Every registered push token, each once (a device with several passes is one push: the pass list it then asks covers them all). */
  allPushTokens(): Promise<string[]>;
  /** Removes every registration with this push token (APNs said it is no longer valid); the number removed. */
  removeByPushToken(pushToken: string): Promise<number>;
}

@Injectable()
export class AppleRegistrationsRepository
  implements AppleRegistrationStore, ApplePushTokenStore
{
  customerBySerial(serial: string): Promise<WalletCustomerRow | null> {
    return prisma.customer.findFirst({
      where: { customerNumber: serial, archivedAt: null },
      select: { id: true, customerNumber: true, displayName: true },
    });
  }

  async customersOfDevice(
    deviceLibraryIdentifier: string,
  ): Promise<WalletCustomerRow[]> {
    const rows = await prisma.appleWalletRegistration.findMany({
      where: { deviceLibraryIdentifier, customer: { archivedAt: null } },
      select: {
        customer: {
          select: { id: true, customerNumber: true, displayName: true },
        },
      },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => row.customer);
  }

  async register(
    customerId: string,
    deviceLibraryIdentifier: string,
    pushToken: string,
    keep: number,
  ): Promise<{ created: boolean; evicted: number }> {
    const key = { deviceLibraryIdentifier, customerId };
    const existing = await prisma.appleWalletRegistration.findUnique({
      where: { deviceLibraryIdentifier_customerId: key },
      select: { id: true, pushToken: true },
    });
    if (existing) {
      if (existing.pushToken !== pushToken)
        await prisma.appleWalletRegistration.update({
          where: { id: existing.id },
          data: { pushToken },
        });
      return { created: false, evicted: 0 };
    }
    try {
      await prisma.appleWalletRegistration.create({
        data: { ...key, pushToken },
      });
    } catch (error) {
      // two registrations of the same device at once: the other one won, this is the "already registered" answer
      if ((error as { code?: string }).code === "P2002")
        return { created: false, evicted: 0 };
      throw error;
    }
    return { created: true, evicted: await this.evictOldest(customerId, keep) };
  }

  /** Every registration of the pass past the newest `keep` (by creation, then id): the number removed. */
  private async evictOldest(customerId: string, keep: number): Promise<number> {
    const surplus = await prisma.appleWalletRegistration.findMany({
      where: { customerId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: keep,
      select: { id: true },
    });
    if (surplus.length === 0) return 0;
    const { count } = await prisma.appleWalletRegistration.deleteMany({
      where: { id: { in: surplus.map((row) => row.id) } },
    });
    return count;
  }

  async unregister(
    customerId: string,
    deviceLibraryIdentifier: string,
  ): Promise<boolean> {
    const { count } = await prisma.appleWalletRegistration.deleteMany({
      where: { customerId, deviceLibraryIdentifier },
    });
    return count > 0;
  }

  async allPushTokens(): Promise<string[]> {
    const rows = await prisma.appleWalletRegistration.findMany({
      distinct: ["pushToken"],
      select: { pushToken: true },
    });
    return rows.map((row) => row.pushToken);
  }

  async removeByPushToken(pushToken: string): Promise<number> {
    const { count } = await prisma.appleWalletRegistration.deleteMany({
      where: { pushToken },
    });
    return count;
  }
}
