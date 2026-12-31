import { Module } from "@nestjs/common";

import { CustomersModule } from "../customers/customers.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { OwnedDocumentsModule } from "../documents/owned-documents.module.js";
import { AquariumDocumentsController } from "./aquarium-documents.controller.js";
import { IcpLetterService } from "./icp/icp-letter.service.js";
import {
  HttpLabLetterAiClient,
  LAB_LETTER_AI_CLIENT,
} from "./icp/lab-letter.ai-client.js";
import { IcpReportRepository } from "./icp/icp-report.repository.js";
import { IcpReportsController } from "./icp/icp-reports.controller.js";
import { IcpReportsService } from "./icp/icp-reports.service.js";
import { IcpReportService } from "./icp/icp-report.service.js";
import { AquariumMaintainersRepository } from "./aquarium-maintainers.repository.js";
import { AquariumMaintainersService } from "./aquarium-maintainers.service.js";
import { AquariumMeasurementXlsx } from "./aquarium-measurement-xlsx.js";
import { AquariumMeasurementsRepository } from "./aquarium-measurements.repository.js";
import { AquariumMeasurementAggregateRepository } from "./aquarium-measurement-aggregate.repository.js";
import { AquariumMeasurementAggregateService } from "./aquarium-measurement-aggregate.service.js";
import { AquariumMeasurementsService } from "./aquarium-measurements.service.js";
import { AquariumReefClubController } from "./aquarium-reefclub.controller.js";
import { AquariumReefClubService } from "./aquarium-reefclub.service.js";
import { ReefClubRunOutReminderService } from "./reefclub-runout-reminder.service.js";
import { AquariumsController } from "./aquariums.controller.js";
import { JevRecommendationCandidateSource } from "./recommendation/jev-candidate-source.js";
import { AquariumsRepository } from "./aquariums.repository.js";
import { AquariumsService } from "./aquariums.service.js";
import { HttpMeasurementRecommendationAiClient } from "./recommendation/measurement-recommendation.ai-client.js";
import {
  MEASUREMENT_RECOMMENDATION_AI_CLIENT,
  RECOMMENDATION_CANDIDATE_SOURCE,
} from "./recommendation/measurement-recommendation.contract.js";
import { MeasurementRecommendationService } from "./recommendation/measurement-recommendation.service.js";
import {
  createReefClubShopMailSender,
  REEFCLUB_SHOP_MAIL_SENDER,
} from "./reefclub-shop-mail-sender.js";

/**
 * A `CustomersModule` IMPORTÁLVA, NEM ÚJRAÍRVA.
 *
 * Az "ügyfél tulajdon, új ügyféllel" eset a MEGLÉVŐ `CustomersRepository.
 * create()`-et hívja (lásd `aquariums.service.ts`), hogy az akváriumhoz
 * felvitt új ügyfél ugyanazt a számozást, validációt és tábla-alakot kapja,
 * mint bárhol máshol a rendszerben. A `CustomersModule` már exportálja a
 * repository-t, tehát nincs szükség duplikált providerre.
 */
@Module({
  // the aquarium's documents are the shared store's (t-20261204-dokumodell-tar, step 2)
  imports: [CustomersModule, NotificationsModule, OwnedDocumentsModule],
  controllers: [
    AquariumsController,
    AquariumReefClubController,
    AquariumDocumentsController,
    IcpReportsController,
  ],
  providers: [
    AquariumsRepository,
    AquariumsService,
    IcpReportRepository,
    IcpReportService,
    IcpReportsService,
    IcpLetterService,
    { provide: LAB_LETTER_AI_CLIENT, useClass: HttpLabLetterAiClient },
    AquariumMeasurementsRepository,
    AquariumMeasurementsService,
    AquariumMeasurementAggregateRepository,
    AquariumMeasurementAggregateService,
    AquariumReefClubService,
    ReefClubRunOutReminderService,
    {
      // null when the internal API has no REEFCLUB_SMTP_*: the service then keeps the shared sender
      provide: REEFCLUB_SHOP_MAIL_SENDER,
      useFactory: () => createReefClubShopMailSender(),
    },
    AquariumMeasurementXlsx,
    AquariumMaintainersRepository,
    AquariumMaintainersService,
    MeasurementRecommendationService,
    {
      provide: MEASUREMENT_RECOMMENDATION_AI_CLIENT,
      useClass: HttpMeasurementRecommendationAiClient,
    },
    {
      provide: RECOMMENDATION_CANDIDATE_SOURCE,
      // a JEV ellenőrzött hatás-értékeiből (kártya 2b3983e1, a terv 4. lépése)
      useClass: JevRecommendationCandidateSource,
    },
  ],
  // the measurement service is exported for the AquaWiz import, which writes through its quiet door (`recordFromIntegration`)
  exports: [AquariumsService, AquariumMeasurementsService],
})
export class AquariumsModule {}
