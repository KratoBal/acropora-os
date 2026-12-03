import { Module } from "@nestjs/common";

import { LoyaltyCardTextsModule } from "../loyalty-card-texts/loyalty-card-texts.module.js";
import { AppleRegistrationsRepository } from "./apple-registrations.repository.js";
import { AppleWebServiceController } from "./apple-web-service.controller.js";
import { AppleWebService } from "./apple-web-service.js";
import { AppleWalletPushes } from "./apple-wallet-push.service.js";
import { LoyaltyWalletAdminController } from "./loyalty-wallet-admin.controller.js";
import { LoyaltyWalletController } from "./loyalty-wallet.controller.js";
import { LoyaltyWalletRepository } from "./loyalty-wallet.repository.js";
import { LoyaltyWalletLinks } from "./loyalty-wallet.service.js";
import { WalletRunsRepository } from "./wallet-runs.js";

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
    // the push after a card change (ec749b25, step 3): listens to the card's change notifier, nothing to call it
    AppleWalletPushes,
    WalletRunsRepository,
  ],
  exports: [LoyaltyWalletLinks, WalletRunsRepository],
})
export class LoyaltyWalletModule {}
