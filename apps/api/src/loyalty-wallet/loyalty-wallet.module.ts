import { Module } from "@nestjs/common";

import { LoyaltyCardTextsModule } from "../loyalty-card-texts/loyalty-card-texts.module.js";
import { AppleRegistrationsRepository } from "./apple-registrations.repository.js";
import { AppleWebServiceController } from "./apple-web-service.controller.js";
import { AppleWebService } from "./apple-web-service.js";
import { LoyaltyWalletAdminController } from "./loyalty-wallet-admin.controller.js";
import { LoyaltyWalletController } from "./loyalty-wallet.controller.js";
import { LoyaltyWalletRepository } from "./loyalty-wallet.repository.js";
import { LoyaltyWalletLinks } from "./loyalty-wallet.service.js";

/** A hűségkártya Wallet-modulja; a szolgáltatást (`LoyaltyWalletLinks`) a levél modulja importálja. */
@Module({
  imports: [LoyaltyCardTextsModule],
  controllers: [
    LoyaltyWalletController,
    LoyaltyWalletAdminController,
    AppleWebServiceController,
  ],
  providers: [
    LoyaltyWalletRepository,
    LoyaltyWalletLinks,
    AppleRegistrationsRepository,
    AppleWebService,
  ],
  exports: [LoyaltyWalletLinks],
})
export class LoyaltyWalletModule {}
