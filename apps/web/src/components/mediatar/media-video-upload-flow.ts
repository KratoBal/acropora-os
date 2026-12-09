import {
  MEDIA_UPLOAD_VIDEO_KINDS,
  MEDIA_VIDEO_UPLOAD_LIMITS,
  type MediaUploadVideoKind,
  type MediaVideoUploadStatus,
  type MediaVideoUploadView,
} from "@acropora/types";
import { ApiError } from "@/lib/api/client";

/**
 * THE VIDEO UPLOAD'S STEPS WITHOUT THE SCREEN (task os-mediatar-video-feltoltes, PR 3; the plan v2/2, v2/5). A video goes up in 8 MiB chunks, ONE at a time,
 * through the API; the server says which chunks it holds, so a broken connection, a closed tab or a second look at the page continues from there. Every
 * step takes the server calls as an argument, so the specs run it with a fake server and no React.
 */
export interface VideoCalls {
  status(signal?: AbortSignal): Promise<MediaVideoUploadStatus>;
  init(
    input: { sizeBytes: number; extension: string; lastModified?: string },
    signal?: AbortSignal,
  ): Promise<MediaVideoUploadView>;
  get(id: string, signal?: AbortSignal): Promise<MediaVideoUploadView>;
  putChunk(
    id: string,
    n: number,
    chunk: Blob,
    signal?: AbortSignal,
  ): Promise<void>;
  complete(id: string, signal?: AbortSignal): Promise<MediaVideoUploadView>;
  abort(id: string, signal?: AbortSignal): Promise<MediaVideoUploadView>;
}

/** The wait between tries of one chunk, in ms: a short network gap passes, a long one stops the upload (it can be resumed). */
export const CHUNK_RETRY_DELAYS_MS = [1000, 3000, 8000, 20000];
/** How often a PROCESSING upload is looked at. */
export const POLL_INTERVAL_MS = 3000;
/** How many looks in a row may fail (the network) before the screen gives up polling; the upload itself goes on on the server. */
const POLL_FAILURES_ALLOWED = 5;

export type Wait = (ms: number, signal?: AbortSignal) => Promise<void>;

export const sleep: Wait = (ms, signal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** The kind the server takes, from the file's extension first (a browser often reports an empty or odd type for a `.mov`), then from its type. */
export function videoKindOf(file: {
  name: string;
  type: string;
}): MediaUploadVideoKind | null {
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  const byName = MEDIA_UPLOAD_VIDEO_KINDS.find((kind) => kind === extension);
  if (byName) return byName;
  if (extension) return null;
  if (file.type === "video/mp4") return "mp4";
  if (file.type === "video/quicktime") return "mov";
  return null;
}

export function chunkCountOf(size: number, chunkBytes: number): number {
  return Math.ceil(size / chunkBytes);
}

/** The bytes of chunk `n`: all of `chunkBytes`, the last one what is left. */
export function chunkLengthOf(
  n: number,
  size: number,
  chunkBytes: number,
): number {
  return Math.max(0, Math.min(chunkBytes, size - n * chunkBytes));
}

/** A short network gap, a busy server or a rate limit: worth another try. Anything else (not_uploading, out of range, 4xx) will not change by waiting. */
export function isRetryable(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 0 ||
      error.status === 429 ||
      error.status === 502 ||
      error.status === 503 ||
      error.status === 504 ||
      error.status === 500)
  );
}

const isAbort = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";

/** The upload to continue: the one the server already holds for this person (the same size), or a new one. A different video running blocks the start. */
export class VideoUploadBlocked extends Error {
  constructor(
    readonly reason: "other_running" | "processing",
    readonly view: MediaVideoUploadView,
  ) {
    super(reason);
    this.name = "VideoUploadBlocked";
  }
}

/** Is this file the one the running upload was started with: the size, the modification time and the kind all match. */
export function isSameFile(
  view: Pick<MediaVideoUploadView, "sizeBytes" | "lastModified" | "extension">,
  file: Pick<File, "size" | "lastModified">,
  kind: MediaUploadVideoKind,
): boolean {
  return (
    view.sizeBytes === file.size &&
    view.lastModified === file.lastModified &&
    view.extension === kind
  );
}

export async function startOrResume(
  calls: VideoCalls,
  file: Pick<File, "size" | "lastModified">,
  kind: MediaUploadVideoKind,
  status: MediaVideoUploadStatus,
  signal?: AbortSignal,
): Promise<MediaVideoUploadView> {
  const current = status.current;
  if (current?.state === "PROCESSING")
    throw new VideoUploadBlocked("processing", current);
  if (current?.state === "UPLOADING") {
    // the SAME file, by three things the server kept at the start (barracuda on #3363): the size alone would let two files of one size be joined into one
    // video (half of one, half of the other) that the library's upload key could not delete
    if (!isSameFile(current, file, kind))
      throw new VideoUploadBlocked("other_running", current);
    // the chunk list from this moment, not from a page that was opened an hour ago
    return calls.get(current.id, signal);
  }
  return calls.init(
    {
      sizeBytes: file.size,
      extension: kind,
      lastModified: String(file.lastModified),
    },
    signal,
  );
}

/** Sends the chunks the server does not hold yet, one by one; `onProgress` gets the bytes the server holds so far. Throws the last error when a chunk will not go. */
export async function sendMissingChunks(args: {
  calls: VideoCalls;
  file: Pick<File, "size" | "slice">;
  view: MediaVideoUploadView;
  signal?: AbortSignal;
  onProgress?: (bytesHeld: number) => void;
  wait?: Wait;
  delaysMs?: readonly number[];
}): Promise<void> {
  const {
    calls,
    file,
    view,
    signal,
    onProgress,
    wait = sleep,
    delaysMs = CHUNK_RETRY_DELAYS_MS,
  } = args;
  const held = new Set(view.receivedChunks);
  let bytesHeld = 0;
  for (const n of held)
    bytesHeld += chunkLengthOf(n, view.sizeBytes, view.chunkBytes);
  onProgress?.(bytesHeld);
  for (let n = 0; n < view.chunkCount; n += 1) {
    if (held.has(n)) continue;
    const start = n * view.chunkBytes;
    const chunk = file.slice(start, start + view.chunkBytes);
    for (let attempt = 0; ; attempt += 1) {
      try {
        await calls.putChunk(view.id, n, chunk, signal);
        break;
      } catch (error) {
        if (isAbort(error) || signal?.aborted) throw error;
        const delay = delaysMs[attempt];
        if (!isRetryable(error) || delay === undefined) throw error;
        await wait(delay, signal);
      }
    }
    bytesHeld += chunkLengthOf(n, view.sizeBytes, view.chunkBytes);
    onProgress?.(bytesHeld);
  }
}

/** Looks at a PROCESSING (or just completed) upload until it is finished (DONE, FAILED or ABORTED). Returns that last view. */
export async function pollUntilFinished(args: {
  calls: VideoCalls;
  id: string;
  signal?: AbortSignal;
  onView?: (view: MediaVideoUploadView) => void;
  wait?: Wait;
  intervalMs?: number;
}): Promise<MediaVideoUploadView> {
  const {
    calls,
    id,
    signal,
    onView,
    wait = sleep,
    intervalMs = POLL_INTERVAL_MS,
  } = args;
  let failures = 0;
  for (;;) {
    try {
      const view = await calls.get(id, signal);
      failures = 0;
      onView?.(view);
      if (view.state !== "PROCESSING" && view.state !== "UPLOADING")
        return view;
    } catch (error) {
      if (isAbort(error) || signal?.aborted) throw error;
      failures += 1;
      if (!isRetryable(error) || failures > POLL_FAILURES_ALLOWED) throw error;
    }
    await wait(intervalMs, signal);
  }
}

/** The whole way for one video: reserve or resume, send, complete, wait for the end. */
export async function uploadVideo(args: {
  calls: VideoCalls;
  file: File;
  kind: MediaUploadVideoKind;
  status: MediaVideoUploadStatus;
  signal?: AbortSignal;
  onStart?: (view: MediaVideoUploadView) => void;
  onProgress?: (bytesHeld: number) => void;
  onView?: (view: MediaVideoUploadView) => void;
  wait?: Wait;
  delaysMs?: readonly number[];
  intervalMs?: number;
}): Promise<MediaVideoUploadView> {
  const { calls, file, kind, status, signal } = args;
  if (file.size > MEDIA_VIDEO_UPLOAD_LIMITS.maxBytes)
    throw new ApiError("A videó túl nagy.", 400, "size_not_allowed");
  const view = await startOrResume(calls, file, kind, status, signal);
  args.onStart?.(view);
  await sendMissingChunks({
    calls,
    file,
    view,
    signal,
    onProgress: args.onProgress,
    wait: args.wait,
    delaysMs: args.delaysMs,
  });
  const completed = await calls.complete(view.id, signal);
  args.onView?.(completed);
  return pollUntilFinished({
    calls,
    id: view.id,
    signal,
    onView: args.onView,
    wait: args.wait,
    intervalMs: args.intervalMs,
  });
}

/** What the person reads for a failed upload: the code is the server's, the sentence is ours. `restartable` is true where the chunks are kept and "Újraindítás" can go on. */
export function videoFailure(code: string | null): {
  text: string;
  restartable: boolean;
} {
  switch (code) {
    case "restart":
      return {
        text: "A feldolgozás megszakadt (a szerver újraindult vagy elakadt).",
        restartable: true,
      };
    case "library_timeout":
      return {
        text: "A NAS nem válaszolt időben, a videó nem került fel.",
        restartable: true,
      };
    case "library_unreachable":
      return { text: "A NAS most nem érhető el.", restartable: true };
    case "album_failed":
      return {
        text: "A videó felkerült a NAS-ra, de a feltöltési albumba nem sikerült betenni.",
        restartable: true,
      };
    case "cleaner_failed":
      return {
        text: "A videóból nem sikerült kivenni a helyadatot és a készülék adatait, ezért nem került a NAS-ra.",
        restartable: false,
      };
    case "not_a_video":
      return {
        text: "A fájl nem érvényes mp4 vagy mov videó.",
        restartable: false,
      };
    case "size_mismatch":
      return {
        text: "A feltöltött darabok mérete nem egyezik a videó méretével.",
        restartable: false,
      };
    default:
      return { text: "A feltöltés nem sikerült.", restartable: false };
  }
}
