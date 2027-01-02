import { Module } from "@nestjs/common";

import { storedCredentialProvider } from "../../integrations/medusa/medusa-projection.credentials.js";
import { phoneCartClientFromEnvironment } from "./webshop-phone-carts.client.js";
import { WebshopPhoneCartsController } from "./webshop-phone-carts.controller.js";
import { WebshopPhoneCartsRepository } from "./webshop-phone-carts.repository.js";
import {
  PHONE_CART_CLIENT,
  PHONE_CART_CLOCK,
  WebshopPhoneCartsService,
  type PhoneCartClientFactory,
} from "./webshop-phone-carts.service.js";

/** The client a call asks for: the stored Medusa credential, resolved per call, as the coupons do. */
export const phoneCartClientFactory: PhoneCartClientFactory = async () => {
  const resolved = await storedCredentialProvider().resolve();
  return phoneCartClientFromEnvironment(resolved.apiKey);
};

@Module({
  controllers: [WebshopPhoneCartsController],
  providers: [
    WebshopPhoneCartsService,
    WebshopPhoneCartsRepository,
    { provide: PHONE_CART_CLIENT, useValue: phoneCartClientFactory },
    { provide: PHONE_CART_CLOCK, useValue: () => new Date() },
  ],
})
export class WebshopPhoneCartsModule {}
