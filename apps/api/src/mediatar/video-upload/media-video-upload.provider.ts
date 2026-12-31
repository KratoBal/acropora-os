import { Logger } from "@nestjs/common";

import { ImmichHttpUploader } from "../upload/immich-upload.client.js";
import { ImmichVideoUploader } from "./immich-video-upload.client.js";
import { mediaVideoUploadConfig } from "./media-video-upload.config.js";
import { recordVideoTempDirWritable } from "./media-video-upload.health.js";
import type { VideoPreparer } from "./media-video-upload.preparer.js";
import type { VideoUploadParts } from "./media-video-upload.service.js";
import {
  VideoUploadStorage,
  readMountinfo,
  videoTempDirProblem,
  videoTempDirUnmountedWarning,
} from "./media-video-upload.storage.js";

/**
 * The parts of the video upload from the environment, read once at the start, or null (the upload OFF). The cleaner is passed in (the module gives it when
 * ffmpeg and ffprobe start, else `null`): without one the upload is OFF whatever the settings say, and the start log says so (a video must not reach the NAS
 * with its GPS). And the temp folder must be writable by this process, or the upload is OFF, loudly. A folder that is not on a mounted volume only logs an error: the
 * upload stays on, but a redeploy would take the kept chunks.
 */
export function mediaVideoUploadPartsFromEnv(
  preparer: VideoPreparer | null,
  environment: NodeJS.ProcessEnv = process.env,
  mounts: () => string | null = readMountinfo,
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
  // a folder this process cannot write is a configuration error to be seen at the START, not an EACCES in the middle of a person's upload: OFF, loudly
  const problem = videoTempDirProblem(config.tempDir);
  recordVideoTempDirWritable(problem);
  if (problem) {
    logger.error(`the video upload is OFF: ${problem}`);
    return null;
  }
  // the upload stays ON: a half upload lost to a redeploy is a nuisance, not a reason to refuse every video; but it is said where the deploy log is read
  const unmounted = videoTempDirUnmountedWarning(config.tempDir, mounts());
  if (unmounted) logger.error(`the video upload is on, BUT ${unmounted}`);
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
