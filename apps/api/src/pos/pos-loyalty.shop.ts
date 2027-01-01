import { Injectable } from "@nestjs/common";

import { MedusaAdminHttpError } from "../integrations/medusa/medusa-admin.client.js";
import { WebshopOrdersService } from "../orders/webshop-orders/webshop-orders.service.js";
import { priceRulesClientFromStoredCredential } from "../webshop-price-rules/webshop-price-rules.client.js";
import {
  PosLoyaltyShopError,
  type PosLoyaltyShop,
} from "./pos-loyalty.ports.js";

/** A webshop hibája a kassza szemével: a 404 nincs ilyen vevő, a 409 elutasítás, minden más újrapróbálható. */
function shopError(error: unknown, what: string): PosLoyaltyShopError {
  if (error instanceof MedusaAdminHttpError) {
    if (error.status === 404)
      return new PosLoyaltyShopError("no_customer", `${what}: HTTP 404`);
    if (error.status === 409)
      return new PosLoyaltyShopError("conflict", `${what}: HTTP 409`);
    return new PosLoyaltyShopError(
      "transient",
      `${what}: HTTP ${error.status}`,
    );
  }
  return new PosLoyaltyShopError(
    "transient",
    `${what}: ${error instanceof Error ? error.name : "hiba"}`,
  );
}

/**
 * A webshop (Medusa) főkönyve és beállításai a tárolt hitelesítéssel, hívásonként feloldva (a kulcscsere újraindítás nélkül hat).
 * A pontgyűjtés beállításai ugyanazok, mint a webshopé (Beállítások > Hűségpont és árszabályok): egy kapcsoló, egy százalék.
 */
@Injectable()
export class MedusaPosLoyaltyShop implements PosLoyaltyShop {
  constructor(private readonly orders: WebshopOrdersService) {}

  async settings() {
    try {
      const loyalty = await (
        await priceRulesClientFromStoredCredential()
      ).getLoyaltySettings();
      // egy webshop a #882 előtt nem ad pontgyűjtési részt: ott nincs gyűjtés
      const accrual = loyalty.accrual?.settings;
      const redemption = loyalty.settings;
      const value = redemption?.value;
      const number = (raw: unknown, fallback: number) =>
        typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
      return {
        accrualEnabled: accrual?.enabled === true,
        percent: typeof accrual?.percent === "number" ? accrual.percent : 0,
        onSaleItems: accrual?.onSaleItems === true,
        pointValueHuf: typeof value === "number" && value >= 1 ? value : 1,
        redemption: {
          enabled: redemption?.enabled === true,
          minPoints: number(redemption?.minPoints, 0),
          minOrderHuf: number(redemption?.minOrder, 0),
          maxPercent: number(redemption?.maxPercent, 100),
        },
      };
    } catch (error) {
      throw shopError(error, "A pontgyűjtés beállítása nem olvasható");
    }
  }

  async adjust(input: {
    customerId: string;
    points: number;
    reason: string;
    reference: string;
  }) {
    try {
      const client = await this.orders.adminClient();
      const outcome = await client.adjustCustomerLoyalty({
        customer_id: input.customerId,
        points: input.points,
        reason: input.reason,
        reference: input.reference,
      });
      return {
        entryId: outcome.adjustment.entry.id,
        balance: outcome.adjustment.balance,
        created: outcome.created,
      };
    } catch (error) {
      throw shopError(error, "A pont jóváírása nem ment át");
    }
  }

  async balance(customerId: string): Promise<number> {
    try {
      const client = await this.orders.adminClient();
      return (await client.customerLoyalty(customerId, 1)).balance;
    } catch (error) {
      throw shopError(error, "Az egyenleg nem olvasható");
    }
  }
}
