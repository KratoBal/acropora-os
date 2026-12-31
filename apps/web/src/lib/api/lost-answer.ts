import { isRefusalStatus } from "@acropora/types";

import { ApiError } from "./client";

/**
 * THE SERVER REFUSED WHAT WAS ASKED, so it was not recorded, and a corrected request may go with a new idempotency key.
 *
 * Everything else is a LOST ANSWER: the request may have been recorded, and only the same one may be sent again, with its key. That
 * holds for a broken connection (`apiRequest` gives it as an `ApiError` with status 0, not as a `TypeError`), for 5xx, and for 401,
 * 403, 408 and 429: refusing the retry, they say nothing about the first request (barracuda, #3671). And for 404: a proxy gives one in
 * plain text while the server behind it is being replaced, which is just when an answer gets lost.
 */
export function refusedByServer(cause: unknown): cause is ApiError {
  return cause instanceof ApiError && isRefusalStatus(cause.status);
}
