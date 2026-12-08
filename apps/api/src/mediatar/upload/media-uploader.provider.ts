import { Logger } from "@nestjs/common";

import {
  ImmichHttpUploader,
  type ImmichUploader,
} from "./immich-upload.client.js";
import { mediaUploadConfig } from "./media-upload.config.js";

/**
 * The uploader from the environment, read once at the start, or null. A wrong setting (not merely an absent one) is logged as an ERROR
 * at the start, the tagging album above all (barracuda 68789): the deployment log says the upload is off and why, not only the screen.
 */
export function mediaUploaderFromEnv(
  environment: NodeJS.ProcessEnv = process.env,
): ImmichUploader | null {
  const config = mediaUploadConfig(environment);
  const logger = new Logger("MediaUpload");
  if (config.enabled) {
    logger.log("the upload into the library's target album is on");
    return new ImmichHttpUploader(config.settings);
  }
  if (config.loud) logger.error(`the upload is OFF: ${config.reason}`);
  else logger.log(`the upload is off: ${config.reason}`);
  return null;
}
