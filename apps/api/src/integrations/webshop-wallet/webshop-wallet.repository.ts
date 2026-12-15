import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/** The OS customer a webshop customer is linked to (`CustomerExternalAccount`, system MEDUSA). Read only. */
@Injectable()
export class WebshopWalletRepository {
  private readonly database = prisma;

  async osCustomerOfMedusa(medusaCustomerId: string): Promise<string | null> {
    const row = await this.database.customerExternalAccount.findUnique({
      where: {
        system_externalId: { system: "MEDUSA", externalId: medusaCustomerId },
      },
      select: { customerId: true },
    });
    return row?.customerId ?? null;
  }
}
