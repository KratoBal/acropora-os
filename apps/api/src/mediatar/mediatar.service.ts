import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  type HttpException,
} from "@nestjs/common";
import type {
  MediaLibrarySearchQuery,
  MediaLibrarySearchResult,
  MediaLibraryStatus,
  MediaLibraryThumbnailSize,
} from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import { ImmichClient, type MediaLibraryImage } from "./immich.client.js";

/**
 * An `ImmichApiError` as the HTTP answer the OS gives: a bad search is 400, a missing asset 404, a library that is not set up 503, and
 * every other failure of the library (refused key, down, an answer that does not fit) is 502. Every answer carries the `code` so the
 * screen can say which (a setting, the key, the network), and never the library's own text or the key.
 */
export function httpFor(error: ImmichApiError): HttpException {
  const body = { message: error.message, code: error.code };
  switch (error.code) {
    case "invalid_query":
      return new BadRequestException(body);
    case "not_found":
      return new NotFoundException(body);
    case "not_configured":
      return new ServiceUnavailableException(body);
    default:
      return new BadGatewayException(body);
  }
}

@Injectable()
export class MediatarService {
  constructor(private readonly client: ImmichClient) {}

  /** Never throws: an unreachable library is an answer (`ok: false` and the code). */
  status(): Promise<MediaLibraryStatus> {
    return this.client.status();
  }

  search(query: MediaLibrarySearchQuery): Promise<MediaLibrarySearchResult> {
    return this.mapped(() => this.client.search(query));
  }

  thumbnail(
    id: string,
    size: MediaLibraryThumbnailSize,
  ): Promise<MediaLibraryImage> {
    return this.mapped(() => this.client.thumbnail(id, size));
  }

  private async mapped<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ImmichApiError) throw httpFor(error);
      throw error;
    }
  }
}
