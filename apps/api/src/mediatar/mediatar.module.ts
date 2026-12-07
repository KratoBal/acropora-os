import { Module } from "@nestjs/common";

import { ImmichClient } from "./immich.client.js";
import { immichClientFor } from "./immich.client.factory.js";
import { MediaLinkRepository } from "./media-link.repository.js";
import { MediaLinkService } from "./media-link.service.js";
import { MediaShareController } from "./media-share.controller.js";
import { MediaShareLogController } from "./media-share-log.controller.js";
import { MediaShareLogRepository } from "./media-share-log.repository.js";
import { MediaShareLogService } from "./media-share-log.service.js";
import { MediaShareRepository } from "./media-share.repository.js";
import {
  MEDIA_SHARE_BASE_URL,
  MediaShareService,
} from "./media-share.service.js";
import { immichMode, immichShareBaseUrl } from "./immich.config.js";
import { MediatarController } from "./mediatar.controller.js";
import { MediatarService } from "./mediatar.service.js";
import { MediaTagController } from "./tags/media-tag.controller.js";
import { MediaTagRepository } from "./tags/media-tag.repository.js";
import { MediaTagService } from "./tags/media-tag.service.js";
import { MEDIA_TAGGER, mediaTaggerFromEnv } from "./tags/media-tagger.js";
import {
  MEDIA_TAGGING_ALBUM,
  mediaTaggingAlbum,
} from "./tags/media-tagging.config.js";
import { MediaTaggingBatchService } from "./tags/media-tagging-batch.service.js";
import { MediaTaggingScheduler } from "./tags/media-tagging.scheduler.js";

/**
 * THE MEDIATAR (task os-mediatar-menu): the OS's door to the media library (Immich, on the NAS). Slice 1 is the client behind the
 * `ImmichClient` seam; slice 2 adds the HTTP surface (status, search, thumbnail) and the screen; slice 3 adds the links to OS records (the
 * product first); the share links join it in a later slice. Nothing here copies a file.
 */
@Module({
  controllers: [
    MediatarController,
    MediaTagController,
    MediaShareController,
    // the share links' log, read (mediatar-megosztas-naplo)
    MediaShareLogController,
  ],
  providers: [
    { provide: ImmichClient, useFactory: () => immichClientFor() },
    MediatarService,
    MediaLinkRepository,
    MediaLinkService,
    // the share links (os-mediatar-menu): the public address receivers open; in the stub mode a made-up one that opens nothing
    MediaShareRepository,
    {
      provide: MEDIA_SHARE_BASE_URL,
      useFactory: () =>
        immichMode(process.env.IMMICH_API_MODE) === "stub"
          ? "https://stub.invalid"
          : immichShareBaseUrl(process.env.IMMICH_SHARE_BASE_URL),
    },
    MediaShareService,
    MediaShareLogRepository,
    MediaShareLogService,
    // the tags (mediatar-ai-cimkezes): the tagger is null without MEDIA_TAGGING_ENABLED=true AND the AI service's url and token, and a run then answers 503
    MediaTagRepository,
    MediaTagService,
    // the scheduled tagging (plan point 5): OFF unless MEDIA_TAGGING_ENABLED is exactly true
    MediaTaggingBatchService,
    MediaTaggingScheduler,
    {
      provide: MEDIA_TAGGER,
      useFactory: () => mediaTaggerFromEnv(process.env),
    },
    // the one album whose pictures may be tagged (os-mediatar-cimkezes-arc-szuro): null without MEDIA_TAGGING_ALBUM_ID, and then nothing is sent
    {
      provide: MEDIA_TAGGING_ALBUM,
      useFactory: () => mediaTaggingAlbum(process.env).albumId,
    },
  ],
  exports: [ImmichClient, MediatarService, MediaLinkService, MediaTagService],
})
export class MediatarModule {}
