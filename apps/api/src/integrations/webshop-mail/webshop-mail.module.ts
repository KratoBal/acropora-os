import { Module } from "@nestjs/common";

import { TicketMailRepository } from "../../notifications/mail/ticket-mail.repository.js";
import { ServiceTokenRepository } from "../../tasks/service-token.repository.js";
import { WebshopLegalRepository } from "../../webshop-legal/webshop-legal.repository.js";
import { WebshopCustomerDeletedController } from "./webshop-customer-deleted.controller.js";
import { WebshopCustomerDeletedRepository } from "./webshop-customer-deleted.repository.js";
import { WebshopLegalActiveController } from "./webshop-legal-active.controller.js";
import { WebshopMailController } from "./webshop-mail.controller.js";
import { WebshopMailGuard } from "./webshop-mail.guard.js";

/**
 * Both repositories are stateless Prisma wrappers, provided here as
 * `AiProductSearchModule` does, so this module shares nothing with the
 * notifications module but the template table.
 */
@Module({
  controllers: [
    WebshopMailController,
    WebshopLegalActiveController,
    WebshopCustomerDeletedController,
  ],
  providers: [
    WebshopMailGuard,
    ServiceTokenRepository,
    TicketMailRepository,
    WebshopLegalRepository,
    WebshopCustomerDeletedRepository,
  ],
})
export class WebshopMailModule {}
