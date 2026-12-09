import type {
  MediaLibraryAlbum,
  MediaLibraryAsset,
  MediaLibrarySearchQuery,
  MediaLibrarySearchResult,
  MediaLibraryStatus,
  MediaLibraryThumbnailSize,
} from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import {
  ImmichClient,
  type MediaLibraryAssetSource,
  type MediaLibraryImage,
  type MediaLibraryOriginal,
  type MediaLibraryPathPage,
  type MediaLibraryShareRequest,
  type MediaLibrarySharedLink,
  type MediaLibraryVideoStream,
} from "../immich.client.js";
import { MediaErasedRegistry } from "./media-erased.registry.js";

/**
 * THE ONE GATE IN FRONT OF THE LIBRARY FOR AN ERASED PICTURE (task os-mediatar-eltunt-kepek PR 3a, barracuda 69045). From the moment of a
 * person's request the picture may still sit in Immich for days (a person deletes it there), and the OS must not bring it back meanwhile.
 * The Mediatar module gets THIS as its `ImmichClient` (`mediatar.module.ts`, held by `erased-gate.spec.ts`), so every route behind it is
 * covered without a check of its own: the details, the thumbnail and preview (the tagging fetches through them too, so nothing goes to
 * the AI), the original (the download), and a share link naming the picture answer as if the library no longer had it (`not_found`);
 * the library's own search (and so an album's list) leaves it out; its albums are none (the tagging's album gate then refuses).
 * The tag table's searches leave it out in SQL (`media-tag.repository.ts`, `memberSql`).
 *
 * What it does NOT cover: an album link shows the album as it is in Immich (PR 3b takes the picture out of the album or revokes the link).
 */
export class ErasedFilteringImmichClient extends ImmichClient {
  constructor(
    private readonly inner: ImmichClient,
    private readonly erased: MediaErasedRegistry,
  ) {
    super();
  }

  status(): Promise<MediaLibraryStatus> {
    return this.inner.status();
  }

  async search(
    query: MediaLibrarySearchQuery,
  ): Promise<MediaLibrarySearchResult> {
    const result = await this.inner.search(query);
    const erased = await this.erased.ids();
    const items = result.items.filter((asset) => !erased.has(asset.id));
    if (items.length === result.items.length) return result;
    // the library's count is of what it knows through this page: the pictures left out here are left out of it too
    return {
      ...result,
      items,
      total: result.total - (result.items.length - items.length),
    };
  }

  async asset(id: string): Promise<MediaLibraryAsset> {
    await this.refuse(id);
    return this.inner.asset(id);
  }

  async thumbnail(
    id: string,
    size: MediaLibraryThumbnailSize,
  ): Promise<MediaLibraryImage> {
    await this.refuse(id);
    return this.inner.thumbnail(id, size);
  }

  async original(id: string): Promise<MediaLibraryOriginal> {
    await this.refuse(id);
    return this.inner.original(id);
  }

  async videoPlayback(
    id: string,
    range: string | null,
  ): Promise<MediaLibraryVideoStream> {
    await this.refuse(id);
    return this.inner.videoPlayback(id, range);
  }

  albums(): Promise<MediaLibraryAlbum[]> {
    return this.inner.albums();
  }

  album(id: string): Promise<MediaLibraryAlbum> {
    return this.inner.album(id);
  }

  async albumsOfAsset(assetId: string): Promise<string[]> {
    if (await this.erased.has(assetId)) return [];
    return this.inner.albumsOfAsset(assetId);
  }

  async createSharedLink(
    request: MediaLibraryShareRequest,
  ): Promise<MediaLibrarySharedLink> {
    for (const id of request.assetIds ?? []) await this.refuse(id);
    return this.inner.createSharedLink(request);
  }

  deleteSharedLink(id: string): Promise<void> {
    return this.inner.deleteSharedLink(id);
  }

  /** The video projects' path search (mediatar-projektek-s3): an erased picture is left out, and the count with it, as in the search. */
  async searchByPath(
    pathPart: string,
    page: number,
    size: number,
  ): Promise<MediaLibraryPathPage> {
    const result = await this.inner.searchByPath(pathPart, page, size);
    const erased = await this.erased.ids();
    const items = result.items.filter((item) => !erased.has(item.asset.id));
    if (items.length === result.items.length) return result;
    return {
      ...result,
      items,
      total: result.total - (result.items.length - items.length),
    };
  }

  async assetSource(id: string): Promise<MediaLibraryAssetSource> {
    await this.refuse(id);
    return this.inner.assetSource(id);
  }

  /**
   * THE ONE WAY PAST THE GATE, and only to CHECK an erasure (PR 3c): does the library itself still show this picture, erased or not. A
   * picture it shows answers true, one it does not have false; any other failure of the library is thrown. Nothing of the picture is
   * returned, so nothing of it can leak through here.
   */
  async stillInLibrary(id: string): Promise<boolean> {
    try {
      await this.inner.asset(id);
      return true;
    } catch (error) {
      if (error instanceof ImmichApiError && error.code === "not_found")
        return false;
      throw error;
    }
  }

  /** An erased picture answers as one the library does not have: the callers already handle that answer. */
  private async refuse(id: string): Promise<void> {
    if (await this.erased.has(id))
      throw new ImmichApiError("not_found", "the asset is not in the library");
  }
}
