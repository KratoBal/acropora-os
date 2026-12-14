import { Module } from "@nestjs/common";

import { AuthUserResolver } from "../auth/auth-user-resolver.js";
import { ContentAgentGuard } from "../content/content-agent.guard.js";
import { ServiceTokenRepository } from "../tasks/service-token.repository.js";
import { AgentMediatarController } from "./agent/agent-mediatar.controller.js";
import { ErasedFilteringImmichClient } from "./erased/erased-filtering-immich.client.js";
import { MediaErasedRegistry } from "./erased/media-erased.registry.js";
import { MediaErasureController } from "./erased/media-erasure.controller.js";
import {
  MEDIA_ERASURE_NOTES,
  erasureNotesFromEnv,
} from "./erased/media-erasure.notes.js";
import { MediaErasureRepository } from "./erased/media-erasure.repository.js";
import { MediaErasureService } from "./erased/media-erasure.service.js";
import { ImmichClient } from "./immich.client.js";
import { immichClientFor } from "./immich.client.factory.js";
import { MediaCollectionController } from "./media-collection.controller.js";
import { MediaCollectionShareController } from "./media-collection-share.controller.js";
import { MediaCollectionShareService } from "./media-collection-share.service.js";
import { MediaCollectionRepository } from "./media-collection.repository.js";
import { MediaCollectionService } from "./media-collection.service.js";
import { MediaLinkRepository } from "./media-link.repository.js";
import {
  MEDIA_PROJECTS_ROOT,
  mediaProjectsRoot,
} from "./media-project.config.js";
import { MEDIA_PROJECT_NAS } from "./media-project-nas.config.js";
import { mediaProjectNasWriter } from "./media-project-nas.provider.js";
import { MediaProjectController } from "./media-project.controller.js";
import { MediaProjectRepository } from "./media-project.repository.js";
import { MediaProjectService } from "./media-project.service.js";
import { MediaLinkService } from "./media-link.service.js";
import { MediaDownloadController } from "./media-download.controller.js";
import { MediaDownloadRepository } from "./media-download.repository.js";
import {
  MediaPreviewVolume,
  MediaPreviewVolumeRepository,
} from "./media-preview-volume.js";
import { MediaDownloadService } from "./media-download.service.js";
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
import { MediaMissingCleanupService } from "./missing/media-missing-cleanup.service.js";
import { MediaMissingController } from "./missing/media-missing.controller.js";
import { MediaMissingRepository } from "./missing/media-missing.repository.js";
import { MediaTagController } from "./tags/media-tag.controller.js";
import { MediaTagRepository } from "./tags/media-tag.repository.js";
import { MediaTagService } from "./tags/media-tag.service.js";
import { MEDIA_TAGGER, mediaTaggerFromEnv } from "./tags/media-tagger.js";
import {
  MEDIA_TAGGING_ALBUM,
  mediaTaggingAlbum,
} from "./tags/media-tagging.config.js";
import { MediaTaggingBatchService } from "./tags/media-tagging-batch.service.js";
import {
  MEDIA_TAGGING_ALBUM_SOURCES,
  MediaTaggingAlbumStore,
  MediaTaggingAlbums,
  PrismaMediaTaggingAlbumStore,
  mediaTaggingAlbumSourcesFromEnv,
} from "./tags/media-tagging-albums.js";
import { MediaTaggingScheduler } from "./tags/media-tagging.scheduler.js";
import { MediaUploadController } from "./upload/media-upload.controller.js";
import { MediaUploadGate } from "./upload/media-upload.gate.js";
import { MediaUploadRepository } from "./upload/media-upload.repository.js";
import {
  MEDIA_UPLOADER,
  MediaUploadService,
} from "./upload/media-upload.service.js";
import { mediaUploaderFromEnv } from "./upload/media-uploader.provider.js";
import { FfmpegVideoPreparer } from "./video-upload/ffmpeg-video-preparer.js";
import {
  MediaVideoUploadAudit,
  PrismaMediaVideoUploadAudit,
} from "./video-upload/media-video-upload.audit.js";
import { MediaVideoUploadController } from "./video-upload/media-video-upload.controller.js";
import { mediaVideoUploadPartsFromEnv } from "./video-upload/media-video-upload.provider.js";
import {
  MEDIA_VIDEO_UPLOAD_PARTS,
  MediaVideoUploadService,
} from "./video-upload/media-video-upload.service.js";
import {
  MediaVideoUploadStore,
  PrismaMediaVideoUploadStore,
} from "./video-upload/media-video-upload.store.js";
import { MediaVideoUploadSweeper } from "./video-upload/media-video-upload.sweeper.js";

/**
 * THE MEDIATAR (task os-mediatar-menu): the OS's door to the media library (Immich, on the NAS). Slice 1 is the client behind the
 * `ImmichClient` seam; slice 2 adds the HTTP surface (status, search, thumbnail) and the screen; slice 3 adds the links to OS records (the
 * product first); the share links join it in a later slice. Nothing here copies a file.
 */
@Module({
  controllers: [
    MediatarController,
    MediaTagController,
    // the collections: tags as virtual folders with a hand override (b4058c7e)
    MediaCollectionController,
    // a link made from a collection (93949ded)
    MediaCollectionShareController,
    MediaShareController,
    // the download at original size (39bb3232): the cleaned copy, the original for the narrow right, and the log
    MediaDownloadController,
    // the share links' log, read (mediatar-megosztas-naplo)
    MediaShareLogController,
    // the video projects (mediatar-projektek-s1): one NAS folder per video, its path shown; nothing written to the NAS
    MediaProjectController,
    // the upload into the library's target album (56d7a410): its own key and album, off without them
    MediaUploadController,
    // the chunked video upload (3c51d89f): its own routes under /mediatar/upload/video, OFF without the cleaner
    MediaVideoUploadController,
    // the missing-picture cleanup's dry run (os-mediatar-eltunt-kepek PR 2): a list, nothing deleted
    MediaMissingController,
    // the erasure request (os-mediatar-eltunt-kepek PR 3b): erased at once, links revoked, the Immich step on a task
    MediaErasureController,
    // the content agent's read-only door (fd0ef709): its service token, albums, search, thumbnail, the cleaned download; nothing else
    AgentMediatarController,
  ],
  providers: [
    // the content agent's guard and what it reads, given here as in the content module (no shared module, on purpose)
    AuthUserResolver,
    ContentAgentGuard,
    ServiceTokenRepository,
    // every library call goes through the erased-picture gate (os-mediatar-eltunt-kepek PR 3a; held by erased-gate.spec.ts)
    MediaErasedRegistry,
    MediaErasureRepository,
    MediaErasureService,
    // the erasure answer's two sentences, from the settings (os-mediatar-eltunt-kepek PR 3c)
    {
      provide: MEDIA_ERASURE_NOTES,
      useFactory: () => erasureNotesFromEnv(process.env),
    },
    {
      provide: ImmichClient,
      useFactory: (erased: MediaErasedRegistry) =>
        new ErasedFilteringImmichClient(immichClientFor(), erased),
      inject: [MediaErasedRegistry],
    },
    MediatarService,
    MediaLinkRepository,
    MediaLinkService,
    // the share links (os-mediatar-menu): the public address receivers open; in the stub mode a made-up one that opens nothing
    MediaDownloadRepository,
    // the volume of preview-size pictures per person, one audit row at each level (card 312cc583, barracuda's P3)
    MediaPreviewVolumeRepository,
    MediaPreviewVolume,
    MediaDownloadService,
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
    MediaMissingRepository,
    MediaMissingCleanupService,
    MediaCollectionRepository,
    MediaCollectionService,
    MediaCollectionShareService,
    // the video projects (mediatar-projektek-s1): the root is null without MEDIATAR_PROJECTS_ROOT, and the path is then answered without the NAS part
    MediaProjectRepository,
    MediaProjectService,
    {
      provide: MEDIA_PROJECTS_ROOT,
      useFactory: () => mediaProjectsRoot(process.env.MEDIATAR_PROJECTS_ROOT),
    },
    // the project folder writer (card ac6f3a34): null unless MEDIATAR_NAS_FOLDERS_ENABLED is exactly true AND every setting is right
    { provide: MEDIA_PROJECT_NAS, useFactory: () => mediaProjectNasWriter() },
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
    // the per-album switches (os-mediatar-cimkezes-albumok): the rows, the env's default and upload album, and the rule on top of them
    { provide: MediaTaggingAlbumStore, useClass: PrismaMediaTaggingAlbumStore },
    {
      provide: MEDIA_TAGGING_ALBUM_SOURCES,
      useFactory: () => mediaTaggingAlbumSourcesFromEnv(process.env),
    },
    MediaTaggingAlbums,
    // the upload (56d7a410): null without IMMICH_UPLOAD_API_KEY and IMMICH_UPLOAD_ALBUM_ID, and never into the tagging album
    { provide: MEDIA_UPLOADER, useFactory: () => mediaUploaderFromEnv() },
    MediaUploadRepository,
    MediaUploadService,
    MediaUploadGate,
    // the chunked video upload (3c51d89f): the rows in the database, the chunks on the disk, the audit; null parts = OFF (no cleaner in this change)
    { provide: MediaVideoUploadStore, useClass: PrismaMediaVideoUploadStore },
    { provide: MediaVideoUploadAudit, useClass: PrismaMediaVideoUploadAudit },
    {
      provide: MEDIA_VIDEO_UPLOAD_PARTS,
      useFactory: () =>
        mediaVideoUploadPartsFromEnv(
          FfmpegVideoPreparer.available() ? new FfmpegVideoPreparer() : null,
        ),
    },
    MediaVideoUploadService,
    MediaVideoUploadSweeper,
  ],
  exports: [ImmichClient, MediatarService, MediaLinkService, MediaTagService],
})
export class MediatarModule {}
