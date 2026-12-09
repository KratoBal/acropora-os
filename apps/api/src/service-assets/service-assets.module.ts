import { Module } from "@nestjs/common";

import { DecisionsModule } from "../decisions/decisions.module.js";
import { documentStoreProvider } from "./document-store/document-store.provider.js";
import { LegacyPowerConsumptionCountController } from "./legacy-power-consumption-count.controller.js";
import {
  LegacyPowerConsumptionCountSource,
  PrismaLegacyPowerConsumptionCountSource,
} from "./legacy-power-consumption-count.source.js";
import { ServiceAssetsController } from "./service-assets.controller.js";
import { ServiceAssetsRepository } from "./service-assets.repository.js";
import { ServiceAssetsService } from "./service-assets.service.js";

@Module({
  imports: [DecisionsModule],
  controllers: [ServiceAssetsController, LegacyPowerConsumptionCountController],
  providers: [
    documentStoreProvider,
    {
      provide: LegacyPowerConsumptionCountSource,
      useClass: PrismaLegacyPowerConsumptionCountSource,
    },
    ServiceAssetsRepository,
    ServiceAssetsService,
  ],
  exports: [ServiceAssetsRepository, ServiceAssetsService],
})
export class ServiceAssetsModule {}
