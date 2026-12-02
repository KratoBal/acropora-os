import { Injectable, ServiceUnavailableException } from "@nestjs/common";

import { LoyaltyCardLinkService } from "../loyalty-card/loyalty-card-link.service.js";
import { type PosLoyaltyLinker } from "./pos-loyalty.ports.js";

/**
 * A POS KÖTÉS-FELOLDÓJA: csak a MÁR MEGLÉVŐ kötést (CustomerExternalAccount, system MEDUSA) oldja fel, létrehozni nem tud (a kártyát kérő
 * folyamat, a `LoyaltyCardLinkService.request`, hozza létre). A feloldás a törzskártya-modulon át megy, ezért KÖVETI AZ ÖSSZEVONÁST: ha
 * a kötés egy vendégre mutat, amelynek pontjait a regisztráció átvitte (commerce #925, `merged_into`), a kötés a regisztrált vevőre
 * kerül, és a jóváírás, a beváltás és az egyenleg már azon áll (e295215d). Kötés nélkül 503: a jóváírás PENDING marad.
 */
@Injectable()
export class ExistingLinkLoyaltyLinker implements PosLoyaltyLinker {
  constructor(private readonly cards: LoyaltyCardLinkService) {}

  async existingFor(osCustomerId: string): Promise<string | null> {
    return this.cards.existingLink(osCustomerId);
  }

  async medusaCustomerFor(osCustomerId: string) {
    const linked = await this.existingFor(osCustomerId);
    if (!linked)
      throw new ServiceUnavailableException(
        "A vevő webshop-kötése még nincs bekötve.",
      );
    return { medusaCustomerId: linked, source: "linked" };
  }
}
