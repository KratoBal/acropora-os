import { Module } from "@nestjs/common";

import { ImmichClient } from "./immich.client.js";
import { immichClientFor } from "./immich.client.factory.js";
import { MediaLinkRepository } from "./media-link.repository.js";
import { MediaLinkService } from "./media-link.service.js";
import { MediatarController } from "./mediatar.controller.js";
import { MediatarService } from "./mediatar.service.js";
import { MediaTagController } from "./tags/media-tag.controller.js";
import { MediaTagRepository } from "./tags/media-tag.repository.js";
import { MediaTagService } from "./tags/media-tag.service.js";
import { MEDIA_TAGGER, mediaTaggerFromEnv } from "./tags/media-tagger.js";
import { MediaTaggingBatchService } from "./tags/media-tagging-batch.service.js";
import { MediaTaggingScheduler } from "./tags/media-tagging.scheduler.js";

/**
 * THE MEDIATAR (task os-mediatar-menu): the OS's door to the media library (Immich, on the NAS). Slice 1 is the client behind the
 * `ImmichClient` seam; slice 2 adds the HTTP surface (status, search, thumbnail) and the screen; slice 3 adds the links to OS records (the
 * product first); the share links join it in a later slice. Nothing here copies a file.
 */
@Module({
  controllers: [MediatarController, MediaTagController],
  providers: [
    { provide: ImmichClient, useFactory: () => immichClientFor() },
    MediatarService,
    MediaLinkRepository,
    MediaLinkService,
    // the tags (mediatar-ai-cimkezes): the tagger is null without the AI service's url and token, and a run then answers 503
    MediaTagRepository,
    MediaTagService,
    // the scheduled tagging (plan point 5): OFF unless MEDIA_TAGGING_ENABLED is exactly true
    MediaTaggingBatchService,
    MediaTaggingScheduler,
    {
      provide: MEDIA_TAGGER,
      useFactory: () => mediaTaggerFromEnv(process.env),
    },
  ],
  exports: [ImmichClient, MediatarService, MediaLinkService, MediaTagService],
})
export class MediatarModule {}
