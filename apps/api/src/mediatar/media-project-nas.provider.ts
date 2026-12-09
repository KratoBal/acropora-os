import { Logger } from "@nestjs/common";

import { mediaProjectNasConfig } from "./media-project-nas.config.js";
import {
  SftpProjectFolderWriter,
  type MediaProjectFolderWriter,
} from "./media-project-nas.writer.js";

/**
 * The project folder writer from the environment, read once at the start, or null. Switched on with a wrong setting is an ERROR in the
 * start log (the setting's NAME, never its value): the deployment log says the folders are not made and why, not only the screen.
 */
export function mediaProjectNasWriter(
  environment: NodeJS.ProcessEnv = process.env,
): MediaProjectFolderWriter | null {
  const config = mediaProjectNasConfig(environment);
  const logger = new Logger("MediaProjectNas");
  if (config.enabled) {
    logger.log(
      `the project folders are made on the NAS (${config.settings.host}:${config.settings.port}, ${config.settings.root})`,
    );
    return new SftpProjectFolderWriter(config.settings);
  }
  if (config.reason)
    logger.error(`the project folders are NOT made: ${config.reason}`);
  return null;
}
