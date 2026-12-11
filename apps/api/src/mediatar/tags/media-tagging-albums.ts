import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { prisma } from "@acropora/database";
import {
  MEDIA_TAGGING_ALBUM_REASON_MAX,
  MEDIA_TAGGING_ALBUM_REASON_MIN,
  type MediaTaggingAlbumSetting,
  type MediaTaggingAlbumsResponse,
} from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import { ImmichClient } from "../immich.client.js";

/**
 * WHICH ALBUMS THE TAGGING MAY TAKE PICTURES FROM (task os-mediatar-cimkezes-albumok; Balázs 2026-12-11 10:13 and 10:14:17 UTC, OS thread,
 * msg 1580890284081021019 and 1580890462011531275: the OS's uploads too, and a switch per album that he sets).
 *
 * THE RULE: an album is ON when its row says so; the album of `MEDIA_TAGGING_ALBUM_ID` is ON while it has no row (so a deploy changes
 * nothing until a person switches); any other album is OFF until switched. The gate (#3292) and the scheduled round ask
 * `enabledAlbumIds()` at the moment they send, so switching an album off stops its queued pictures from the next picture on.
 *
 * WHY A REASON ON EVERY SWITCH (barracuda 70400, acrobot 70402): the album was the person's statement that a picture has no people on
 * it; the upload album breaks that (anyone's pictures land there), so switching it on is the owner's decision, and the row and its audit
 * line carry where he said it (a Discord message id, for example). A switch off needs a reason too: the log reads both ways.
 */
export const MEDIA_TAGGING_ALBUM_AUDIT_ACTION = "media.tagging-album.set";

/** The albums the module knows from the environment: the default tagging album and the upload album (either may be null). */
export const MEDIA_TAGGING_ALBUM_SOURCES = Symbol(
  "MEDIA_TAGGING_ALBUM_SOURCES",
);
export interface MediaTaggingAlbumSources {
  defaultAlbumId: string | null;
  uploadAlbumId: string | null;
}

export interface MediaTaggingAlbumRow {
  albumId: string;
  enabled: boolean;
  albumName: string | null;
  changedById: string | null;
  reason: string;
  changedAt: Date;
}

/** The rows and their write (an abstract class, so the rule is tested without a database). */
export abstract class MediaTaggingAlbumStore {
  abstract list(): Promise<MediaTaggingAlbumRow[]>;
  /** Upserts the row and writes its audit line in the same transaction. */
  abstract set(
    row: Omit<MediaTaggingAlbumRow, "changedAt">,
    previous: boolean,
  ): Promise<MediaTaggingAlbumRow>;
}

@Injectable()
export class PrismaMediaTaggingAlbumStore extends MediaTaggingAlbumStore {
  list(): Promise<MediaTaggingAlbumRow[]> {
    return prisma.mediaTaggingAlbum.findMany({ orderBy: { albumId: "asc" } });
  }

  set(
    row: Omit<MediaTaggingAlbumRow, "changedAt">,
    previous: boolean,
  ): Promise<MediaTaggingAlbumRow> {
    return prisma.$transaction(async (tx) => {
      const saved = await tx.mediaTaggingAlbum.upsert({
        where: { albumId: row.albumId },
        create: { ...row, changedAt: new Date() },
        update: {
          enabled: row.enabled,
          albumName: row.albumName,
          changedById: row.changedById,
          reason: row.reason,
          changedAt: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          userId: row.changedById,
          action: MEDIA_TAGGING_ALBUM_AUDIT_ACTION,
          entityType: "ImmichAlbum",
          entityId: row.albumId,
          metadata: {
            enabled: row.enabled,
            previous,
            albumName: row.albumName,
            reason: row.reason,
          },
        },
      });
      return saved;
    });
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class MediaTaggingAlbums {
  constructor(
    private readonly store: MediaTaggingAlbumStore,
    private readonly client: ImmichClient,
    @Optional()
    @Inject(MEDIA_TAGGING_ALBUM_SOURCES)
    private readonly sources: MediaTaggingAlbumSources = {
      defaultAlbumId: null,
      uploadAlbumId: null,
    },
  ) {}

  /** The albums switched ON right now, in a stable order (the default album first, then by id). */
  async enabledAlbumIds(): Promise<string[]> {
    const rows = await this.store.list();
    const on = rows.filter((r) => r.enabled).map((r) => r.albumId);
    const fallback = this.sources.defaultAlbumId;
    const withDefault =
      fallback && !rows.some((r) => r.albumId === fallback)
        ? [fallback, ...on]
        : on;
    return [...new Set(withDefault)].sort((a, b) =>
      a === fallback ? -1 : b === fallback ? 1 : a.localeCompare(b),
    );
  }

  /** The albums a person switched OFF (a picture only in these is "switched off", not "not in a tagging album"). */
  async switchedOffAlbumIds(): Promise<Set<string>> {
    return new Set(
      (await this.store.list()).filter((r) => !r.enabled).map((r) => r.albumId),
    );
  }

  /** Every album of the library with its switch, plus a switched album the library no longer lists. */
  async list(): Promise<MediaTaggingAlbumsResponse> {
    const rows = new Map((await this.store.list()).map((r) => [r.albumId, r]));
    let library: { id: string; name: string; assetCount: number }[] = [];
    let libraryError: string | null = null;
    try {
      library = await this.client.albums();
    } catch (error) {
      if (!(error instanceof ImmichApiError)) throw error;
      libraryError = error.code;
    }
    const seen = new Set<string>();
    const albums: MediaTaggingAlbumSetting[] = [];
    for (const album of library) {
      const id = album.id.toLowerCase();
      seen.add(id);
      albums.push(
        this.setting(id, album.name, album.assetCount, true, rows.get(id)),
      );
    }
    for (const [id, row] of rows)
      if (!seen.has(id))
        albums.push(
          this.setting(id, row.albumName, null, libraryError !== null, row),
        );
    const fallback = this.sources.defaultAlbumId;
    if (fallback && !seen.has(fallback) && !rows.has(fallback))
      albums.push(
        this.setting(fallback, null, null, libraryError !== null, undefined),
      );
    albums.sort(
      (a, b) =>
        Number(b.enabled) - Number(a.enabled) ||
        (a.name ?? "").localeCompare(b.name ?? "", "hu") ||
        a.albumId.localeCompare(b.albumId),
    );
    return { albums, libraryError };
  }

  /**
   * A person's switch. The album must be in the library to be switched ON (a library that cannot answer switches nothing on); OFF always
   * goes (a gone album must be switchable off). The reason is required, 3 to 500 characters, trimmed.
   */
  async set(
    albumId: string,
    enabled: boolean,
    reason: string,
    userId: string,
  ): Promise<MediaTaggingAlbumSetting> {
    if (!UUID.test(albumId))
      throw new BadRequestException({
        message: "Az album azonosítója nem UUID.",
        code: "invalid_album",
      });
    const id = albumId.toLowerCase();
    const why = reason.trim();
    if (
      why.length < MEDIA_TAGGING_ALBUM_REASON_MIN ||
      why.length > MEDIA_TAGGING_ALBUM_REASON_MAX
    )
      throw new BadRequestException({
        message: `Az indoklás ${MEDIA_TAGGING_ALBUM_REASON_MIN} és ${MEDIA_TAGGING_ALBUM_REASON_MAX} karakter közötti legyen.`,
        code: "invalid_reason",
      });
    let name: string | null = null;
    let assetCount: number | null = null;
    try {
      const album = (await this.client.albums()).find(
        (a) => a.id.toLowerCase() === id,
      );
      if (album) {
        name = album.name;
        assetCount = album.assetCount;
      } else if (enabled)
        throw new NotFoundException({
          message: "Nincs ilyen album a képtárban.",
          code: "album_not_found",
        });
    } catch (error) {
      if (!(error instanceof ImmichApiError)) throw error;
      if (enabled)
        throw new ServiceUnavailableException({
          message: "A képtár nem válaszol: albumot most nem lehet bekapcsolni.",
          code: `immich_${error.code}`,
        });
    }
    const before = (await this.enabledAlbumIds()).includes(id);
    const previousRow = (await this.store.list()).find((r) => r.albumId === id);
    const saved = await this.store.set(
      {
        albumId: id,
        enabled,
        albumName: name ?? previousRow?.albumName ?? null,
        changedById: userId,
        reason: why,
      },
      before,
    );
    return this.setting(id, saved.albumName, assetCount, name !== null, saved);
  }

  private setting(
    albumId: string,
    name: string | null,
    assetCount: number | null,
    inLibrary: boolean,
    row: MediaTaggingAlbumRow | undefined,
  ): MediaTaggingAlbumSetting {
    const isDefault = albumId === this.sources.defaultAlbumId;
    return {
      albumId,
      name: name ?? row?.albumName ?? null,
      assetCount,
      inLibrary,
      enabled: row ? row.enabled : isDefault,
      source: row ? "SWITCH" : isDefault ? "DEFAULT" : "NONE",
      uploadAlbum: albumId === this.sources.uploadAlbumId,
      changedAt: row ? row.changedAt.toISOString() : null,
      reason: row ? row.reason : null,
    };
  }
}

/** The two album ids the environment names, lower case, or null (a value that is not a UUID is null here; the config modules say why). */
export function mediaTaggingAlbumSourcesFromEnv(
  environment: NodeJS.ProcessEnv = process.env,
): MediaTaggingAlbumSources {
  const read = (name: string) => {
    const raw = environment[name]?.trim();
    return raw && UUID.test(raw) ? raw.toLowerCase() : null;
  };
  return {
    defaultAlbumId: read("MEDIA_TAGGING_ALBUM_ID"),
    uploadAlbumId: read("IMMICH_UPLOAD_ALBUM_ID"),
  };
}
