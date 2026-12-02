import { Module } from "@nestjs/common";

import { LoyaltyWalletController } from "./loyalty-wallet.controller.js";
import { LoyaltyWalletRepository } from "./loyalty-wallet.repository.js";
import { LoyaltyWalletLinks } from "./loyalty-wallet.service.js";

/** A hűségkártya Wallet-modulja; a szolgáltatást (`LoyaltyWalletLinks`) a levél modulja importálja. */
@Module({
  controllers: [LoyaltyWalletController],
  providers: [LoyaltyWalletRepository, LoyaltyWalletLinks],
  exports: [LoyaltyWalletLinks],
})
export class LoyaltyWalletModule {}
