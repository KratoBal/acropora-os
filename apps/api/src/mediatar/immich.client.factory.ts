import { Logger } from "@nestjs/common";

import { immichHttpConfig, immichMode } from "./immich.config.js";
import {
  ImmichClient,
  type MediaLibraryAssetSource,
  type MediaLibraryImage,
  type MediaLibraryOriginal,
  type MediaLibraryPathPage,
  type MediaLibraryShareRequest,
  type MediaLibrarySharedLink,
  type MediaLibraryVideoStream,
} from "./immich.client.js";
import { ImmichHttpClient } from "./immich-http.client.js";
import { ImmichStubClient } from "./immich-stub.client.js";
import { ImmichApiError } from "./immich-api.error.js";
import type {
  MediaLibraryAlbum,
  MediaLibraryAsset,
  MediaLibrarySearchQuery,
  MediaLibrarySearchResult,
  MediaLibraryStatus,
  MediaLibraryThumbnailSize,
} from "@acropora/types";

/** A `live` mode whose address or key is missing or malformed: every call answers not_configured, and the health check says so. */
class UnconfiguredImmichClient extends ImmichClient {
  constructor(private readonly reason: ImmichApiError) {
    super();
  }
  status(): Promise<MediaLibraryStatus> {
    return Promise.resolve({
      ok: false,
      version: null,
      errorCode: this.reason.code,
      mode: "live",
      smartSearch: false,
    });
  }
  search(_query: MediaLibrarySearchQuery): Promise<MediaLibrarySearchResult> {
    return Promise.reject(this.reason);
  }
  asset(_id: string): Promise<MediaLibraryAsset> {
    return Promise.reject(this.reason);
  }
  thumbnail(
    _id: string,
    _size: MediaLibraryThumbnailSize,
  ): Promise<MediaLibraryImage> {
    return Promise.reject(this.reason);
  }
  original(_id: string): Promise<MediaLibraryOriginal> {
    return Promise.reject(this.reason);
  }
  videoPlayback(
    _id: string,
    _range: string | null,
  ): Promise<MediaLibraryVideoStream> {
    return Promise.reject(this.reason);
  }
  albums(): Promise<MediaLibraryAlbum[]> {
    return Promise.reject(this.reason);
  }
  album(_id: string): Promise<MediaLibraryAlbum> {
    return Promise.reject(this.reason);
  }
  albumsOfAsset(_assetId: string): Promise<string[]> {
    return Promise.reject(this.reason);
  }
  searchByPath(
    _pathPart: string,
    _page: number,
    _size: number,
  ): Promise<MediaLibraryPathPage> {
    return Promise.reject(this.reason);
  }
  assetSource(_id: string): Promise<MediaLibraryAssetSource> {
    return Promise.reject(this.reason);
  }
  createSharedLink(
    _request: MediaLibraryShareRequest,
  ): Promise<MediaLibrarySharedLink> {
    return Promise.reject(this.reason);
  }
  deleteSharedLink(_id: string): Promise<void> {
    return Promise.reject(this.reason);
  }
}

/**
 * The client the mode asks for: the stub unless `IMMICH_API_MODE=live`. A live mode with a bad setting does NOT fall back to the stub
 * (the carriers' rule): the client it returns refuses every call with not_configured, and the reason is logged once.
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
