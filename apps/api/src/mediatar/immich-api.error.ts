import { BadGatewayException } from "@nestjs/common";

import type { ImmichApiErrorCode } from "./immich.types.js";

/**
 * An Immich call that did not work, as one error with a CODE (the same shape as `ViesApiError`). The detail never carries the API key
 * or a header: it is the status code, or a short reason of ours. A reader of the log can tell "the key was refused" (UNAUTHORIZED)
 * from "the key lacks a permission" (FORBIDDEN, which Immich answers with 403) from "Immich is down" (NETWORK_FAILED, TIMEOUT, HTTP_5XX).
 */
export class ImmichApiError extends BadGatewayException {
  constructor(
    readonly code: ImmichApiErrorCode,
    readonly detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ImmichApiError";
  }
}
