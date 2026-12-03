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
  /** True if the device was new; an existing device keeps its row and takes the new push token. */
  register(
    customerId: string,
    deviceLibraryIdentifier: string,
    pushToken: string,
  ): Promise<boolean>;
  /** Removes one device from one pass; true if there was such a registration. */
  unregister(
    customerId: string,
    deviceLibraryIdentifier: string,
  ): Promise<boolean>;
}

@Injectable()
export class AppleRegistrationsRepository implements AppleRegistrationStore {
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
  ): Promise<boolean> {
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
      return false;
    }
    try {
      await prisma.appleWalletRegistration.create({
        data: { ...key, pushToken },
      });
      return true;
    } catch (error) {
      // two registrations of the same device at once: the other one won, this is the "already registered" answer
      if ((error as { code?: string }).code === "P2002") return false;
      throw error;
    }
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
}
