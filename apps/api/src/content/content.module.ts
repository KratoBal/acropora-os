import { Module } from "@nestjs/common";

import { AuthUserResolver } from "../auth/auth-user-resolver.js";
import { ServiceTokenRepository } from "../tasks/service-token.repository.js";
import { ArticleImagePublicController } from "./article-image-public.controller.js";
import { ArticleImageRepository } from "./article-image.repository.js";
import { ArticleImageService } from "./article-image.service.js";
import { ArticleRepository } from "./article.repository.js";
import { ARTICLE_ENVIRONMENT, ArticleService } from "./article.service.js";
import { ManufacturerClaimsService } from "../products/manufacturer-claims/manufacturer-claims.service.js";
import { ContentAgentClaimsController } from "./content-agent-claims.controller.js";
import { ContentAgentController } from "./content-agent.controller.js";
import { ContentAgentGuard } from "./content-agent.guard.js";
import { ContentClaimsController } from "./content-claims.controller.js";
import { ContentController } from "./content.controller.js";
import { ContentRepository } from "./content.repository.js";
import { ContentMirrorGuard } from "./content-mirror.guard.js";
import { ContentPairingController } from "./content-pairing.controller.js";
import { ContentPairingRepository } from "./content-pairing.repository.js";
import { ContentPairingService } from "./content-pairing.service.js";
import { MirrorImageCopier } from "./content-mirror-image.copier.js";
import { ContentMirrorRepository } from "./content-mirror.repository.js";
import { ContentMirrorService } from "./content-mirror.service.js";
import { ContentService } from "./content.service.js";
import { TeachingOutputEditRepository } from "./teaching-output-edit.repository.js";
import { TeachingOutputEditService } from "./teaching-output-edit.service.js";
import { TeachingOutputRepository } from "./teaching-output.repository.js";
import {
  TEACHING_OUTPUT_CLOCK,
  TeachingOutputService,
} from "./teaching-output.service.js";
import { TeachingSourceRepository } from "./teaching-source.repository.js";
import { TeachingSourceService } from "./teaching-source.service.js";
import { CalendarEventController } from "./calendar/calendar-event.controller.js";
import { CalendarEventRepository } from "./calendar/calendar-event.repository.js";
import { CalendarEventService } from "./calendar/calendar-event.service.js";
import { CalendarFeedController } from "./calendar/calendar-feed.controller.js";
import { CalendarGapsController } from "./calendar/calendar-gaps.controller.js";
import { CalendarGapsRepository } from "./calendar/calendar-gaps.repository.js";
import { CalendarGapsService } from "./calendar/calendar-gaps.service.js";
import { ContentResultsController } from "./results/content-results.controller.js";
import { ContentResultsRepository } from "./results/content-results.repository.js";
import { ContentResultsService } from "./results/content-results.service.js";
import { CalendarSlotsController } from "./calendar/calendar-slots.controller.js";
import { CalendarSlotsRepository } from "./calendar/calendar-slots.repository.js";
import { CalendarSlotsService } from "./calendar/calendar-slots.service.js";
import { ContentTemplateController } from "./calendar/content-template.controller.js";
import { ContentTemplateRepository } from "./calendar/content-template.repository.js";
import { ContentTemplateService } from "./calendar/content-template.service.js";
import { CalendarFeedRepository } from "./calendar/calendar-feed.repository.js";
import { CalendarFeedService } from "./calendar/calendar-feed.service.js";
import { ProductDataController } from "./product-data/product-data.controller.js";
import { ProductDataRepository } from "./product-data/product-data.repository.js";
import { ProductDataService } from "./product-data/product-data.service.js";

/**
 * A `ServiceTokenRepository` és az `AuthUserResolver` ITT is meg van adva, nem
 * egy közös modulból importálva -- ugyanúgy, ahogy a két AI-modul teszi.
 *
 * Mindkettő állapot nélküli burkoló a Prisma fölött, és a külön megadás azt
 * tartja fenn, hogy a mechanizmusok NE osszanak meg semmit a hasító segédnél
 * és a felhasználó-feloldásnál többet. Egy közös modul, amiből mindenki
 * ugyanazt az őrzőt kapja, pont az a szélesítés lenne, amit a háziredünk tilt.
 */
@Module({
  controllers: [
    ContentController,
    ContentAgentController,
    ContentPairingController,
    ContentAgentClaimsController,
    ContentClaimsController,
    ArticleImagePublicController,
    ProductDataController,
    CalendarFeedController,
    ContentResultsController,
    CalendarEventController,
    ContentTemplateController,
    CalendarSlotsController,
    CalendarGapsController,
  ],
  providers: [
    ContentResultsRepository,
    ContentResultsService,
    CalendarEventRepository,
    CalendarEventService,
    ContentTemplateRepository,
    ContentTemplateService,
    CalendarSlotsRepository,
    CalendarSlotsService,
    CalendarGapsRepository,
    CalendarGapsService,
    CalendarFeedRepository,
    CalendarFeedService,
    ArticleImageRepository,
    ArticleImageService,
    ArticleRepository,
    ArticleService,
    { provide: ARTICLE_ENVIRONMENT, useValue: process.env },
    AuthUserResolver,
    ContentAgentGuard,
    ContentRepository,
    ContentService,
    ContentMirrorGuard,
    ContentPairingRepository,
    ContentPairingService,
    ContentMirrorRepository,
    MirrorImageCopier,
    ContentMirrorService,
    // Stateless over Prisma, no dependencies: the agent entry's own instance (T5.3).
    ManufacturerClaimsService,
    ProductDataRepository,
    ProductDataService,
    ServiceTokenRepository,
    TeachingOutputEditRepository,
    TeachingOutputEditService,
    TeachingOutputRepository,
    TeachingOutputService,
    { provide: TEACHING_OUTPUT_CLOCK, useValue: () => new Date() },
    TeachingSourceRepository,
    TeachingSourceService,
  ],
  exports: [ContentService],
})
export class ContentModule {}
