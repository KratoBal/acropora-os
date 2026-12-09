import { Logger } from "@nestjs/common";

import { ImmichHttpUploader } from "../upload/immich-upload.client.js";
import { ImmichVideoUploader } from "./immich-video-upload.client.js";
import { mediaVideoUploadConfig } from "./media-video-upload.config.js";
import type { VideoPreparer } from "./media-video-upload.preparer.js";
import type { VideoUploadParts } from "./media-video-upload.service.js";
import { VideoUploadStorage } from "./media-video-upload.storage.js";

/**
 * The parts of the video upload from the environment, read once at the start, or null (the upload OFF). The cleaner is passed in: THIS CHANGE HAS NONE
 * (`null`), so the video upload is OFF whatever the settings say, and the start log says so (a video must not reach the NAS with its GPS). The next
 * change installs the cleaner and passes it here.
 */
export function mediaVideoUploadPartsFromEnv(
  preparer: VideoPreparer | null,
  environment: NodeJS.ProcessEnv = process.env,
): VideoUploadParts | null {
  const logger = new Logger("MediaVideoUpload");
  const config = mediaVideoUploadConfig(environment);
  if (!config.enabled) {
    if (config.loud) logger.error(`the video upload is OFF: ${config.reason}`);
    else logger.log(`the video upload is off: ${config.reason}`);
    return null;
  }
  if (!preparer) {
    logger.warn(
      "the video upload is OFF: no metadata cleaner is installed (a video would reach the library with its location and device)",
    );
    return null;
  }
  logger.log("the video upload is on (chunks through the API)");
  const album = new ImmichHttpUploader(config.settings);
  const video = new ImmichVideoUploader(config.settings);
  return {
    storage: new VideoUploadStorage(config.tempDir),
    preparer,
    library: {
      upload: (file) => video.upload(file),
      addToAlbum: (assetId) => album.addToAlbum(assetId),
    },
  };
}
