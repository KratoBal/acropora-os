import { Module } from "@nestjs/common";

import { LoyaltyCardImagesRepository } from "./loyalty-card-images.repository.js";
import { LoyaltyCardImagesService } from "./loyalty-card-images.service.js";
import { LoyaltyCardTextsRepository } from "./loyalty-card-texts.repository.js";
import { LoyaltyCardTextsService } from "./loyalty-card-texts.service.js";

/** The loyalty card's wording and Wallet images: the card mail, the Wallet passes and the Customer texts page all read and write them here. */
@Module({
  providers: [
    LoyaltyCardTextsRepository,
    LoyaltyCardImagesRepository,
    {
      provide: LoyaltyCardImagesService,
      useFactory: (repository: LoyaltyCardImagesRepository) =>
        new LoyaltyCardImagesService(repository),
      inject: [LoyaltyCardImagesRepository],
    },
    {
      provide: LoyaltyCardTextsService,
      useFactory: (repository: LoyaltyCardTextsRepository) =>
        new LoyaltyCardTextsService(repository),
      inject: [LoyaltyCardTextsRepository],
    },
  ],
  exports: [LoyaltyCardTextsService, LoyaltyCardImagesService],
})
export class LoyaltyCardTextsModule {}
