import { DOCUMENT_UPLOAD_LIMITS } from "@acropora/types";

/**
 * A FILE THE API WOULD REFUSE IS SAID TO BE TOO LARGE HERE, before it is sent. Sent, it never got the API's own answer: Next passes on 10 MB of a
 * body and cuts the rest, the API waits for it, and half a minute later the partner sees an error that says nothing. `null`: it may go.
 */
export function tooLargeMessage(body: unknown): string | null {
  if (!(body instanceof FormData)) return null;
  const files = [...new Set(body.keys())]
    .flatMap((name) => body.getAll(name))
    .filter((value): value is File => value instanceof File);
  return bySize(files).message;
}

/** The files that may go, and a sentence that names the rest: said when they are chosen, before a ticket is made for them. */
export function bySize(files: readonly File[]): {
  fit: File[];
  message: string | null;
} {
  const limit = DOCUMENT_UPLOAD_LIMITS.fileSizeBytes;
  const large = files.filter(({ size }) => size > limit);
  return {
    fit: files.filter(({ size }) => size <= limit),
    message: large.length
      ? `A fájl túl nagy (${large.map(({ name }) => name).join(", ")}): egy fájl legfeljebb ${limit / 1024 / 1024} MB lehet.`
      : null,
  };
}
