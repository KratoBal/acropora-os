import { Module } from "@nestjs/common";

import { LoyaltyCardTextsRepository } from "./loyalty-card-texts.repository.js";
import { LoyaltyCardTextsService } from "./loyalty-card-texts.service.js";

/** The loyalty card's wording: the card mail, the Wallet passes and the Customer texts page all read and write it here. */
@Module({
  providers: [
    LoyaltyCardTextsRepository,
    {
      provide: LoyaltyCardTextsService,
      useFactory: (repository: LoyaltyCardTextsRepository) =>
        new LoyaltyCardTextsService(repository),
      inject: [LoyaltyCardTextsRepository],
    },
  ],
  exports: [LoyaltyCardTextsService],
})
export class LoyaltyCardTextsModule {}
