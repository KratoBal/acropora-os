import { isAbsolute } from "node:path";

import type { VideoUploadTempHealth } from "@acropora/types";

import {
  readMountinfo,
  videoTempDirMount,
} from "./media-video-upload.storage.js";

/** The start's write probe, kept for /health: null until the provider has run it. A moment of the start, not a live test. */
let writableAtStart: boolean | null = null;

/** The provider calls this with the result of `videoTempDirProblem` (null = the process could write there). */
export function recordVideoTempDirWritable(problem: string | null): void {
  writableAtStart = problem === null;
}

/** For tests: forget the start's result. */
export function resetVideoTempDirWritable(): void {
  writableAtStart = null;
}

/**
 * THE VIDEO UPLOAD'S TEMP FOLDER ON /health: the folder the process was told to use (`MEDIATAR_VIDEO_TEMP_DIR`, the ONLY source: the code has no default and
 * the Dockerfile only creates `/data/mediatar-video-tmp`, it does not set the variable) and whether that folder is on a mounted volume. Read from the
 * environment and the mount table at the moment of the request (a small file); it never throws, because /health must not answer 503 (the container's
 * health check restarts on that).
 */
export function videoUploadTempHealth(
  environment: NodeJS.ProcessEnv = process.env,
  mounts: () => string | null = readMountinfo,
  writable: () => boolean | null = () => writableAtStart,
): VideoUploadTempHealth | null {
  try {
    // literal reads, so the env-template coverage spec sees the names
    const flag = environment.MEDIATAR_VIDEO_UPLOAD_ENABLED?.trim();
    const raw = environment.MEDIATAR_VIDEO_TEMP_DIR?.trim();
    const dir = raw && isAbsolute(raw) ? raw : null;
    return {
      enabled: flag === "true",
      dir,
      storage: dir ? videoTempDirMount(dir, mounts()) : "unknown",
      writableAtStart: dir ? writable() : null,
    };
  } catch {
    return null;
  }
}
