import { DOCUMENT_UPLOAD_LIMITS } from "@acropora/types";

/**
 * A FILE THE API WOULD REFUSE IS SAID TO BE TOO LARGE HERE, before it is sent. Sent, it never got the API's own answer: Next passes on 10 MB of a
 * body and cuts the rest, the API waits for it, and half a minute later the partner sees an error that says nothing. `null`: it may go.
 */
export function tooLargeMessage(body: unknown): string | null {
  if (!(body instanceof FormData)) return null;
  const limit = DOCUMENT_UPLOAD_LIMITS.fileSizeBytes;
  for (const name of new Set(body.keys()))
    for (const value of body.getAll(name))
      if (value instanceof File && value.size > limit)
        return `A fájl túl nagy (${value.name}): egy fájl legfeljebb ${limit / 1024 / 1024} MB lehet.`;
  return null;
}
