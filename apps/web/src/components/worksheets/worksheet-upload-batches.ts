import { DOCUMENT_UPLOAD_LIMITS } from "@acropora/types";

import { PROXY_BODY_LIMIT_BYTES } from "@/lib/proxy-body-limit";

/**
 * The most one request carries, in bytes: three quarters of what the web proxy passes on (PROXY_BODY_LIMIT_BYTES, 64 MiB; above it the
 * request is cut with a 413 and NOTHING in it is stored), so the multipart envelope has room. Derived, not a new number.
 */
export const UPLOAD_BATCH_MAX_BYTES = (PROXY_BODY_LIMIT_BYTES / 4) * 3;

export interface UploadBatches {
  /** Requests to send one after the other: each has at most `DOCUMENT_UPLOAD_LIMITS.files` files and stays under `UPLOAD_BATCH_MAX_BYTES`. */
  batches: File[][];
  /** Files over the server's per-file size: named to the user, never sent (the server would refuse the whole request, not just the file). */
  tooLarge: File[];
}

/**
 * Splits a selection into requests the proxy and the server both take (Luca's worksheet upload, barracuda's review of #3415: ten phone
 * photos of 4-8 MB went up as ONE request, over the proxy's 64 MiB, and none was stored). Order is kept; a file that does not fit the
 * running batch starts the next one.
 */
export function planUploadBatches(files: readonly File[]): UploadBatches {
  const tooLarge = files.filter(
    (file) => file.size > DOCUMENT_UPLOAD_LIMITS.fileSizeBytes,
  );
  const batches: File[][] = [];
  let current: File[] = [];
  let currentBytes = 0;
  for (const file of files) {
    if (file.size > DOCUMENT_UPLOAD_LIMITS.fileSizeBytes) continue;
    if (
      current.length > 0 &&
      (current.length >= DOCUMENT_UPLOAD_LIMITS.files ||
        currentBytes + file.size > UPLOAD_BATCH_MAX_BYTES)
    ) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(file);
    currentBytes += file.size;
  }
  if (current.length > 0) batches.push(current);
  return { batches, tooLarge };
}

/** "12,0 MB" style size for the message that names a refused file. */
export function uploadSizeLabel(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toLocaleString("hu-HU", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} MB`;
}
