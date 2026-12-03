import { Module } from "@nestjs/common";

import { LoyaltyCardChanges } from "./loyalty-card-changes.js";
import { LoyaltyCardImagesRepository } from "./loyalty-card-images.repository.js";
import { LoyaltyCardImagesService } from "./loyalty-card-images.service.js";
import { LoyaltyCardTextsRepository } from "./loyalty-card-texts.repository.js";
import { LoyaltyCardTextsService } from "./loyalty-card-texts.service.js";

/** The loyalty card's wording and Wallet images: the card mail, the Wallet passes and the Customer texts page all read and write them here. */
@Module({
  providers: [
    LoyaltyCardTextsRepository,
    LoyaltyCardImagesRepository,
    LoyaltyCardChanges,
    {
      provide: LoyaltyCardImagesService,
      useFactory: (
        repository: LoyaltyCardImagesRepository,
        changes: LoyaltyCardChanges,
      ) => new LoyaltyCardImagesService(repository, changes),
      inject: [LoyaltyCardImagesRepository, LoyaltyCardChanges],
    },
    {
      provide: LoyaltyCardTextsService,
      useFactory: (
        repository: LoyaltyCardTextsRepository,
        changes: LoyaltyCardChanges,
      ) => new LoyaltyCardTextsService(repository, changes),
      inject: [LoyaltyCardTextsRepository, LoyaltyCardChanges],
    },
  ],
  exports: [
    LoyaltyCardTextsService,
    LoyaltyCardImagesService,
    LoyaltyCardChanges,
  ],
})
export class LoyaltyCardTextsModule {}
