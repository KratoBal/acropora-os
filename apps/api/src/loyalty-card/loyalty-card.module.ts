import { Module } from "@nestjs/common";

import { MedusaModule } from "../integrations/medusa/medusa.module.js";
import { LoyaltyCardTextsModule } from "../loyalty-card-texts/loyalty-card-texts.module.js";
import { LoyaltyWalletModule } from "../loyalty-wallet/loyalty-wallet.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { LoyaltyCardController } from "./loyalty-card.controller.js";
import { LoyaltyCardWalletHealthController } from "./loyalty-card-wallet-health.controller.js";
import { LoyaltyCardRefreshController } from "./loyalty-card-refresh.controller.js";
import { LoyaltyCardRefreshService } from "./loyalty-card-refresh.service.js";
import { LoyaltyCardLinkService } from "./loyalty-card-link.service.js";
import { LoyaltyCardRepository } from "./loyalty-card.repository.js";

/** A digitális törzskártya (kártya e295215d): az OS-vevő webshop-vevője, a kártya és a bolti pont innen nő. */
@Module({
  imports: [
    MedusaModule,
    NotificationsModule,
    LoyaltyWalletModule,
    LoyaltyCardTextsModule,
  ],
  controllers: [
    LoyaltyCardController,
    LoyaltyCardRefreshController,
    LoyaltyCardWalletHealthController,
  ],
  providers: [
    LoyaltyCardRepository,
    LoyaltyCardLinkService,
    LoyaltyCardRefreshService,
  ],
  exports: [LoyaltyCardLinkService],
})
export class LoyaltyCardModule {}
