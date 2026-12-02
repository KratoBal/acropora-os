import { Injectable } from "@nestjs/common";

import { UnasApiClient } from "../imports/unas/unas-api.client.js";
import { UnasAuthService } from "../imports/unas/unas-auth.service.js";
import type {
  UnasPointsAccount,
  UnasPointsPort,
} from "./pos-loyalty-unas.ports.js";

/**
 * Az élő kötés: a környezet SAJÁT UNAS-kapcsolata (`UnasAuthService`, a Beállítások UNAS kulcsa vagy `UNAS_API_KEY`). A teszt OS
 * kulcsa az élő boltra mutat (acrobot 65216): ott az írás kapcsolója KI, és ez az osztály csak olvas.
 */
@Injectable()
export class UnasPointsAdapter implements UnasPointsPort {
  constructor(
    private readonly api: UnasApiClient,
    private readonly auth: UnasAuthService,
  ) {}

  async find(email: string): Promise<UnasPointsAccount[]> {
    const rows = await this.api.getCustomersByEmail(
      await this.auth.getToken(),
      email,
    );
    return rows.map((row) => ({
      externalId: row.externalId,
      balance: row.pointsBalance,
    }));
  }

  async write(
    externalId: string,
    balance: number,
    approval: string,
  ): Promise<void> {
    await this.api.setCustomerPoints(await this.auth.getToken(), {
      externalId,
      balance,
      approval,
    });
  }
}
