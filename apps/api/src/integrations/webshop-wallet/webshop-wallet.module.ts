import { Module } from "@nestjs/common";

import { LoyaltyWalletModule } from "../../loyalty-wallet/loyalty-wallet.module.js";
import { ServiceTokenRepository } from "../../tasks/service-token.repository.js";
import { WebshopWalletController } from "./webshop-wallet.controller.js";
import { WebshopWalletGuard } from "./webshop-wallet.guard.js";
import { WebshopWalletRepository } from "./webshop-wallet.repository.js";

/** The webshop's wallet-link endpoint (card cbbf69e9); the links come from the Wallet module, the lookup is its own small read. */
@Module({
  imports: [LoyaltyWalletModule],
  controllers: [WebshopWalletController],
  providers: [
    WebshopWalletGuard,
    ServiceTokenRepository,
    WebshopWalletRepository,
  ],
})
export class WebshopWalletModule {}
