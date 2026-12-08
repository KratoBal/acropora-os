import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  MEDIA_SHARE_DEFAULT_ALBUM_DAYS,
  MEDIA_SHARE_DEFAULT_DAYS,
  MEDIA_SHARE_MAX_ASSETS,
  MEDIA_SHARE_MAX_DAYS,
  type MediaShareCreateInput,
  type MediaShareLinkView,
} from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import { ImmichClient } from "./immich.client.js";
import { mapLimited } from "./map-limited.js";
import {
  MediaShareRepository,
  type MediaShareRow,
  type ShareListFilter,
} from "./media-share.repository.js";
import { httpFor } from "./mediatar.service.js";

/** The public address of the library's share pages (`IMMICH_SHARE_BASE_URL`), or null when it is not set. */
export const MEDIA_SHARE_BASE_URL = Symbol("MEDIA_SHARE_BASE_URL");

const LIBRARY_CONCURRENCY = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * THE SHARE LINKS (task os-mediatar-menu; the rules are acrobot's, 68170). The OS makes a link only when it can say WHO, UNTIL WHEN and
 * WHICH pictures, and only for pictures the library has right now:
 *
 *   - the expiry is required: `expiresInDays`, 7 by default, 1 to 30; the library gets the date, so a link never outlives the OS's rule;
 *   - the password is optional and never stored (the row only remembers that there is one); downloads are off unless asked for;
 *   - the pictures' metadata is never shown (the client fixes it), nothing can be uploaded;
 *   - the making and the revoking each write a log row, in the same transaction as the link row;
 *   - the OS revokes only links that have a row here: it never lists or deletes the library key's other links.
 *
 * The order matters: the library is asked about the pictures BEFORE a link is made, and if the row cannot be written after the library made
 * the link, the library's link is removed again (best effort) so a link nobody recorded does not stay alive.
 */
@Injectable()
export class MediaShareService {
  constructor(
    private readonly shares: MediaShareRepository,
    private readonly client: ImmichClient,
    @Inject(MEDIA_SHARE_BASE_URL) private readonly baseUrl: string | null,
  ) {}

  /** The clock: a method so a test can move it. */
  protected now(): number {
    return Date.now();
  }

  create(
    input: MediaShareCreateInput,
    userId: string,
  ): Promise<MediaShareLinkView> {
    return this.make(input, userId, null);
  }

  /**
   * A LINK MADE FROM A COLLECTION (card 93949ded): the same link as a picture link, with the same rules and the same code, for the
   * collection's pictures AT THIS MOMENT. A snapshot: the link does not follow the collection. The link and its log row name the collection
   * (copied). A picture the library has lost since is left out, not a failure of the whole link; none left is 400 `collection_empty`.
   */
  createFromCollection(
    source: { id: string; name: string },
    assetIds: string[],
    input: Omit<
      MediaShareCreateInput,
      "assetIds" | "albumId" | "acknowledgeLiveAlbum"
    >,
    userId: string,
  ): Promise<MediaShareLinkView> {
    return this.make({ ...input, assetIds }, userId, source);
  }

  private async make(
    input: MediaShareCreateInput,
    userId: string,
    source: { id: string; name: string } | null,
  ): Promise<MediaShareLinkView> {
    const baseUrl = this.requireBaseUrl();
    // A LINK NEVER LETS THE RECEIVER DOWNLOAD (barracuda's survey 2026-12-08, acrobot 68802, card ebb63729). The library hands a shared
    // link's download out as the ORIGINAL file, with its whole EXIF (the place, the phone, often its serial number), and `showMetadata: false`
    // only hides that on the web page. The pictures are from a private account, and a link travels outside the company. A caller that asks
    // for it is REFUSED (400), not silently overridden: a sender who ticked "may download" and gets a link that cannot would hand it over
    // believing otherwise. The library call below carries no such field at all (`immich-http.client.ts` fixes it to false).
    // The real original download (metadata stripped, logged, a separate right) is its own item of the roadmap, not this.
    if (input.allowDownload === true)
      throw new BadRequestException({
        message:
          "a share link cannot let the receiver download the original file (it carries the place and the device of the picture)",
        code: "download_not_allowed",
      });
    const hasPictures = (input.assetIds?.length ?? 0) > 0;
    // EXACTLY ONE of the pictures and the album
    if (hasPictures === (input.albumId !== undefined))
      throw invalid("a link names pictures or an album, exactly one of them");
    // an album link shows the album as it is while it lives: the sender must say they know it, here and not only on the screen (a caller
    // without the screen must not make one without it)
    if (!hasPictures && input.acknowledgeLiveAlbum !== true)
      throw new BadRequestException({
        message:
          "an album link shows what is put into the album until it expires: acknowledgeLiveAlbum must be true",
        code: "acknowledgement_required",
      });
    let assetIds = [...new Set(input.assetIds ?? [])];
    if (hasPictures && assetIds.length > MEDIA_SHARE_MAX_ASSETS)
      throw invalid(`1 to ${MEDIA_SHARE_MAX_ASSETS} pictures a link`);
    const days =
      input.expiresInDays ??
      (hasPictures ? MEDIA_SHARE_DEFAULT_DAYS : MEDIA_SHARE_DEFAULT_ALBUM_DAYS);
    if (!Number.isInteger(days) || days < 1 || days > MEDIA_SHARE_MAX_DAYS)
      throw invalid(`the expiry is 1 to ${MEDIA_SHARE_MAX_DAYS} days`);
    const password = input.password ? input.password : undefined;
    const description = input.description?.trim() || undefined;

    // the pictures (or the album) must be in the library now: one that is not is 404 and nothing is made
    const album = hasPictures
      ? null
      : await this.inLibrary(() => this.client.album(input.albumId!));
    if (hasPictures) {
      const present = await this.inLibrary(() =>
        mapLimited(assetIds, LIBRARY_CONCURRENCY, async (id) => {
          try {
            await this.client.asset(id);
            return id;
          } catch (error) {
            // only a collection's link tolerates a lost picture: a picture link that names one is 404 and nothing is made
            if (
              source &&
              error instanceof ImmichApiError &&
              error.code === "not_found"
            )
              return null;
            throw error;
          }
        }),
      );
      assetIds = present.filter((id): id is string => id !== null);
      if (assetIds.length === 0)
        throw new BadRequestException({
          message: "the collection has no picture the library still has",
          code: "collection_empty",
        });
    }
    const expiresAt = new Date(this.now() + days * DAY_MS);
    const link = await this.inLibrary(() =>
      this.client.createSharedLink({
        ...(album ? { albumId: album.id } : { assetIds }),
        expiresAt: expiresAt.toISOString(),
        password,
        description,
      }),
    );
    try {
      const row = await this.shares.create({
        immichLinkId: link.id,
        immichKey: link.key,
        assetIds: album ? [] : assetIds,
        albumId: album?.id ?? null,
        albumName: album?.name ?? null,
        collectionId: source?.id ?? null,
        collectionName: source?.name ?? null,
        liveAlbumAcknowledged: album !== null,
        expiresAt,
        allowDownload: false,
        hasPassword: password !== undefined,
        description: description ?? null,
        createdById: userId,
      });
      return this.view(row, baseUrl);
    } catch (error) {
      // a link nobody recorded must not stay alive in the library
      await this.client.deleteSharedLink(link.id).catch(() => undefined);
      throw error;
    }
  }

  async list(filter: ShareListFilter = {}): Promise<MediaShareLinkView[]> {
    const baseUrl = this.requireBaseUrl();
    return (await this.shares.list(filter)).map((row) =>
      this.view(row, baseUrl),
    );
  }

  /**
   * Revokes one of OUR links. A link already revoked is returned as it is (no second log line). A link the library no longer has is
   * revoked here too (it is gone either way); any other failure of the library leaves the row alone, because the link may still be alive.
   */
  async revoke(id: string, userId: string): Promise<MediaShareLinkView> {
    const baseUrl = this.requireBaseUrl();
    const row = await this.shares.find(id);
    if (!row)
      throw new NotFoundException({
        message: "there is no such link",
        code: "not_found",
      });
    if (row.revokedAt) return this.view(row, baseUrl);
    try {
      await this.client.deleteSharedLink(row.immichLinkId);
    } catch (error) {
      if (!(error instanceof ImmichApiError && error.code === "not_found")) {
        if (error instanceof ImmichApiError) throw httpFor(error);
        throw error;
      }
    }
    const done = await this.shares.markRevoked(id, userId);
    return this.view(done ?? row, baseUrl);
  }

  private requireBaseUrl(): string {
    if (this.baseUrl === null)
      throw new ServiceUnavailableException({
        message:
          "the public address of the share pages is not set (IMMICH_SHARE_BASE_URL, https)",
        code: "not_configured",
      });
    return this.baseUrl;
  }

  private async inLibrary<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ImmichApiError) throw httpFor(error);
      throw error;
    }
  }

  private view(row: MediaShareRow, baseUrl: string): MediaShareLinkView {
    const revoked = row.revokedAt !== null;
    return {
      id: row.id,
      url: `${baseUrl}/share/${row.immichKey}`,
      assetIds: row.assetIds,
      albumId: row.albumId,
      albumName: row.albumName,
      collectionId: row.collectionId,
      collectionName: row.collectionName,
      expiresAt: row.expiresAt.toISOString(),
      allowDownload: row.allowDownload,
      hasPassword: row.hasPassword,
      description: row.description,
      state: revoked
        ? "REVOKED"
        : row.expiresAt.getTime() <= this.now()
          ? "EXPIRED"
          : "ACTIVE",
      createdAt: row.createdAt.toISOString(),
      createdByName: row.createdByName,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      revokedByName: row.revokedByName,
    };
  }
}

const invalid = (message: string) =>
  new BadRequestException({ message, code: "invalid_query" });
