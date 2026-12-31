import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Inject,
  Optional,
  Param,
  UseGuards,
} from "@nestjs/common";

import { Public } from "../../auth/decorators/public.decorator.js";
import { loyaltyCardOn } from "../../loyalty-card/loyalty-card.switch.js";
import { LoyaltyWalletLinks } from "../../loyalty-wallet/loyalty-wallet.service.js";
import { WEBSHOP_WALLET_ENVIRONMENT } from "./webshop-wallet.config.js";
import { WebshopWalletGuard } from "./webshop-wallet.guard.js";
import { WebshopWalletRepository } from "./webshop-wallet.repository.js";

/** What the webshop gets: no card, or the card's two links (a platform that is not set up is `null`). */
export type WebshopWalletAnswer =
  { card: false } | { card: true; apple: string | null; google: string | null };

/** A webshop customer's id as Medusa makes it (`cus_01...`): letters, digits, underscore, hyphen. Anything else is no id. */
const MEDUSA_CUSTOMER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * THE WEBSHOP ASKS FOR A CUSTOMER'S WALLET LINKS (card cbbf69e9, Balázs 2026-12-15: a registered customer's account offers the loyalty
 * card for the phone). The webshop's backend sends the SIGNED-IN customer's own id (never one a request carried), the OS finds the OS
 * customer linked to it (`CustomerExternalAccount`) and answers with the links the card mail would carry (`LoyaltyWalletLinks.forCustomer`).
 *
 * `{ card: false }` is the one answer for everything that is no card: the card is switched off, the webshop customer is linked to no
 * OS customer, the customer is archived or has no number. The webshop shows a sentence for it, not an error, and cannot tell the cases
 * apart (nor should it: a not linked customer is not a failure). A customer with a card for whom no link can be built (the wallet or
 * both platforms off) gets `card: true` with both links `null` (card 50df4bfe). The links are the ones a card
 * mail carries (signed, 180 days, bound to the customer and the platform), so this adds no new way to a card, only a new place to get its link.
 *
 * Read-only: it builds links, stores nothing, and logs no customer data.
 */
@Controller("integrations/webshop-wallet")
@Public()
@UseGuards(WebshopWalletGuard)
export class WebshopWalletController {
  private readonly environment: NodeJS.ProcessEnv;

  constructor(
    private readonly customers: WebshopWalletRepository,
    private readonly wallet: LoyaltyWalletLinks,
    @Optional()
    @Inject(WEBSHOP_WALLET_ENVIRONMENT)
    environment?: NodeJS.ProcessEnv,
  ) {
    this.environment = environment ?? process.env;
  }

  // the answer is access to a customer's name and number for 180 days: no cache keeps it, not a shared one and not an intermediate proxy (barracuda 73905)
  @Header("Cache-Control", "no-store")
  @Get("customers/:medusaCustomerId")
  async links(
    @Param("medusaCustomerId") medusaCustomerId: string,
  ): Promise<WebshopWalletAnswer> {
    if (!MEDUSA_CUSTOMER_ID.test(medusaCustomerId))
      throw new BadRequestException("Hibás vevő-azonosító.");
    // the card is the parent switch of the wallet: off, there is nothing to hand out (the card's own endpoints answer 404 then)
    if (!loyaltyCardOn(this.environment)) return { card: false };
    const osCustomerId =
      await this.customers.osCustomerOfMedusa(medusaCustomerId);
    if (!osCustomerId) return { card: false };
    const links = await this.wallet.forCustomer(osCustomerId);
    if (links) return { card: true, apple: links.apple, google: links.google };
    // no link can be built (the wallet or both platforms are off): the customer's card is still a card, so the webshop must not say there is none
    return (await this.customers.hasCard(osCustomerId))
      ? { card: true, apple: null, google: null }
      : { card: false };
  }
}
