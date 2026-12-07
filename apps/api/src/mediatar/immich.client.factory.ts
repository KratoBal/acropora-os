import { Logger } from "@nestjs/common";

import { immichHttpConfig, immichMode } from "./immich.config.js";
import { ImmichClient } from "./immich.client.js";
import { ImmichHttpClient } from "./immich-http.client.js";
import { ImmichStubClient } from "./immich-stub.client.js";
import { ImmichApiError } from "./immich-api.error.js";
import type {
  MediaSearchQuery,
  MediaSearchResult,
  MediaServerStatus,
} from "./immich.types.js";

/** A `live` mode whose address or key is missing or malformed: every call answers NOT_CONFIGURED, and the health check says so. */
class UnconfiguredImmichClient extends ImmichClient {
  constructor(private readonly reason: ImmichApiError) {
    super();
  }
  status(): Promise<MediaServerStatus> {
    return Promise.resolve({
      reachable: false,
      mode: "live",
      error: this.reason.code,
    });
  }
  search(_query: MediaSearchQuery): Promise<MediaSearchResult> {
    return Promise.reject(this.reason);
  }
}

/**
 * The client the mode asks for: the stub unless `IMMICH_API_MODE=live`. A live mode with a bad setting does NOT fall back to the stub
 * (the carriers' rule): the client it returns refuses every call with NOT_CONFIGURED, and the reason is logged once.
 */
export function immichClientFor(
  environment: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
  logger = new Logger("Mediatar"),
): ImmichClient {
  const mode = immichMode(environment.IMMICH_API_MODE);
  if (mode === "stub") {
    logger.log("Immich mode: stub (demo assets, no library is contacted)");
    return new ImmichStubClient();
  }
  try {
    const config = immichHttpConfig(environment);
    logger.log(`Immich mode: live (${config.apiUrl})`);
    return new ImmichHttpClient(config, fetchImpl);
  } catch (error) {
    if (!(error instanceof ImmichApiError)) throw error;
    logger.error(
      `Immich mode is live but not usable: ${error.detail ?? error.code}`,
    );
    return new UnconfiguredImmichClient(error);
  }
}
