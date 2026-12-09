import type { MediaUploadVideoKind } from "@acropora/types";

/** A cleaning step that stopped the upload, with a short code the person's screen can tell (`cleaner_failed`, `not_a_video`, ...). */
export class VideoPrepareError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "VideoPrepareError";
  }
}

export interface PreparedVideo {
  /** The cleaned file, inside `workDir`. */
  path: string;
  extension: MediaUploadVideoKind;
  sizeBytes: number;
}

/**
 * THE STEP BETWEEN THE PUT-TOGETHER FILE AND THE LIBRARY (plan v2/6, v2/7): it reads the file, which is UNTRUSTED bytes, decides it is a video (a probe,
 * not the extension and not only the `ftyp` box), and writes a copy with the location, the device and the author taken out. It is an interface here and
 * has NO implementation in this change: without one the video upload stays OFF whatever the settings say, because a video must never reach the NAS
 * with its GPS. The cleaner (the system's ffmpeg and ffprobe) is the next change; tests give the service a fake.
 */
export abstract class VideoPreparer {
  abstract prepare(input: {
    inputPath: string;
    workDir: string;
    extension: MediaUploadVideoKind;
    sizeBytes: number;
  }): Promise<PreparedVideo>;
}
