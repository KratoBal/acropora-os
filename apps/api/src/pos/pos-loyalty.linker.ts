import { Injectable, ServiceUnavailableException } from "@nestjs/common";

import { type PosLoyaltyLinker } from "./pos-loyalty.ports.js";
import { PosLoyaltyRepository } from "./pos-loyalty.repository.js";

/**
 * ÁTMENETI KÖTÉS-FELOLDÓ, amíg az 1. szelet modulja (nautilus, `LoyaltyCardLinkService`, e295215d) nincs a mainen: csak a MÁR
 * MEGLÉVŐ kötést (CustomerExternalAccount, system MEDUSA) oldja fel, létrehozni nem tud. Ma sehol nem tölti senki a kötést,
 * ezért ez 503-at ad, és a jóváírás PENDING marad: a pontgyűjtés a webshopban alapból ki van kapcsolva, így semmi nem torlódik, és
 * a nautilus modul beolvadása után ez a fájl törlődik, a `POS_LOYALTY_LINKER` az övére mutat.
 */
@Injectable()
export class ExistingLinkLoyaltyLinker implements PosLoyaltyLinker {
  constructor(private readonly rows: PosLoyaltyRepository) {}

  async medusaCustomerFor(osCustomerId: string) {
    const linked = await this.rows.medusaLink(osCustomerId);
    if (!linked)
      throw new ServiceUnavailableException(
        "A vevő webshop-kötése még nincs bekötve.",
      );
    return { medusaCustomerId: linked, source: "linked" };
  }
}
