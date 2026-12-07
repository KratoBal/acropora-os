import { BadGatewayException } from "@nestjs/common";

import type { MediaLibraryErrorCode } from "@acropora/types";

/**
 * An Immich call that did not work, as one error with a CODE (the same shape as `ViesApiError`; the codes are the shared `MediaLibraryErrorCode`). The detail never carries the API key
 * or a header: it is the status code, or a short reason of ours. A reader of the log can tell "the key was refused" (unauthorized)
 * from "the key lacks a permission" (forbidden, which Immich answers with 403) from "Immich is down" (unreachable, timeout, upstream_error).
 */
export class ImmichApiError extends BadGatewayException {
  constructor(
    readonly code: MediaLibraryErrorCode,
    readonly detail?: string,
    /** The HTTP status of the library's answer, when the error is one (never the body). */
    readonly httpStatus?: number,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ImmichApiError";
  }
}
