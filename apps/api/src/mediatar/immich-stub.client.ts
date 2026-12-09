import { ImmichApiError } from "./immich-api.error.js";
import { randomBytes, randomUUID } from "node:crypto";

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
import type {
  MediaLibraryAlbum,
  MediaLibraryAsset,
  MediaLibrarySearchQuery,
  MediaLibrarySearchResult,
  MediaLibraryStatus,
  MediaLibraryThumbnailSize,
} from "@acropora/types";

const CITIES = ["Budapest", "Szeged", "Debrecen"] as const;
const SUBJECTS = [
  "Acropora",
  "Zoanthus",
  "Euphyllia",
  "Clownfish",
  "Nano akvarium",
  "Szivattyu",
] as const;

/**
 * The invented ORIGINAL of every stub asset (card 39bb3232): the smallest JPEG the OS's cleaner reads (the start, an EXIF block, a frame header
 * of 64 by 48 pixels, the end), with a GPS position, a device and an author in its EXIF. It is not a picture a browser draws; it is there so the
 * download shows what the cleaning takes out, and so a test of the stub path has something to clean. The coordinates are a Budapest street crossing
 * used as a placeholder, not a place of the shop.
 */
export function stubOriginalJpeg(): Buffer {
  const ascii = (text: string) => Buffer.from(`${text}\0`, "latin1");
  const u16 = (v: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v);
    return b;
  };
  const u32 = (v: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v);
    return b;
  };
  const rational = (n: number, d: number) => Buffer.concat([u32(n), u32(d)]);
  const entry = (tag: number, type: number, count: number, value: Buffer) =>
    Buffer.concat([u16(tag), u16(type), u32(count), value]);
  const inline = (b: Buffer) => Buffer.concat([b, Buffer.alloc(4 - b.length)]);
  // layout: header 8, IFD0 (3 entries: make, author, GPS pointer), the strings, the GPS IFD (4 entries), the rationals
  const make = ascii("StubCam");
  const author = ascii("Stub Author");
  const ifd0Size = 2 + 3 * 12 + 4;
  const makeAt = 8 + ifd0Size;
  const authorAt = makeAt + make.length;
  const gpsAt = authorAt + author.length;
  const gpsSize = 2 + 4 * 12 + 4;
  const ratAt = gpsAt + gpsSize;
  const lat = Buffer.concat([
    rational(47, 1),
    rational(29, 1),
    rational(52, 1),
  ]);
  const lon = Buffer.concat([rational(19, 1), rational(2, 1), rational(25, 1)]);
  const tiff = Buffer.concat([
    Buffer.from("II*\0", "latin1"),
    u32(8),
    u16(3),
    entry(0x010f, 2, make.length, u32(makeAt)),
    entry(0x013b, 2, author.length, u32(authorAt)),
    entry(0x8825, 4, 1, u32(gpsAt)),
    u32(0),
    make,
    author,
    u16(4),
    entry(1, 2, 2, inline(Buffer.from("N\0", "latin1"))),
    entry(2, 5, 3, u32(ratAt)),
    entry(3, 2, 2, inline(Buffer.from("E\0", "latin1"))),
    entry(4, 5, 3, u32(ratAt + lat.length)),
    u32(0),
    lat,
    lon,
  ]);
  const be16 = (v: number) => {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(v);
    return b;
  };
  const app1 = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const sof0 = Buffer.concat([
    Buffer.from([0xff, 0xc0]),
    be16(17),
    Buffer.from([8]),
    be16(48),
    be16(64),
    Buffer.from([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]),
  ]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xe1]),
    be16(app1.length + 2),
    app1,
    sof0,
    Buffer.from([0xff, 0xd9]),
  ]);
}

function pad(n: number, len = 12): string {
  return String(n).padStart(len, "0");
}

/**
 * THE TEST DOUBLE: sixty invented assets (a mix of photos and videos, three cities, six subjects, spread over 2026), answered with the
 * same filters and paging the real client offers. It exists so the menu, the search screen and the tests run without a library, and
 * so a developer sees something before the stage Immich is up. It carries NO real file, name or place of the shop.
 */
export function stubAssets(): MediaLibraryAsset[] {
  return Array.from({ length: 60 }, (_, i) => {
    const subject = SUBJECTS[i % SUBJECTS.length]!;
    const video = i % 7 === 0;
    const month = String((i % 12) + 1).padStart(2, "0");
    const day = String((i % 27) + 1).padStart(2, "0");
    return {
      id: `00000000-0000-4000-8000-${pad(i + 1)}`,
      type: video ? "VIDEO" : "IMAGE",
      fileName: `${subject.replace(/\s/g, "_")}_${pad(i + 1, 4)}.${video ? "mp4" : "jpg"}`,
      mimeType: video ? "video/mp4" : "image/jpeg",
      takenAt: `2026-${month}-${day}T10:${String(i % 60).padStart(2, "0")}:00.000`,
      width: video ? 1920 : 4032,
      height: video ? 1080 : 3024,
      durationMs: video ? 12_000 + i * 100 : null,
      fileSizeBytes: video ? 24_000_000 + i : 4_000_000 + i,
      city: CITIES[i % CITIES.length]!,
      country: "Magyarorszag",
      description: `Demo: ${subject}`,
      isFavorite: i % 10 === 0,
      isOffline: false,
    } satisfies MediaLibraryAsset;
  });
}

/** Three invented albums (the id of the first is a fixed one a test can name); no real album, name or place. */
export function stubAlbums(): MediaLibraryAlbum[] {
  return [
    {
      id: "00000000-0000-4000-9000-000000000001",
      name: "Bemutató: korallok",
      description: "Kitalált minta-album",
      assetCount: 12,
      updatedAt: "2026-12-01T10:00:00.000Z",
    },
    {
      id: "00000000-0000-4000-9000-000000000002",
      name: "Bemutató: eszközök",
      description: null,
      assetCount: 7,
      updatedAt: "2026-11-15T10:00:00.000Z",
    },
    {
      id: "00000000-0000-4000-9000-000000000003",
      name: "Bemutató: üzlet",
      description: null,
      assetCount: 0,
      updatedAt: null,
    },
  ];
}

/**
 * Which invented pictures an invented album holds, by their position in `stubAssets()`: the first album the first twelve, the second the
 * next seven, the third none. The counts are the albums' `assetCount`, so the picker's number and a search inside the album agree.
 */
export function stubAlbumAssetIds(albumId: string): string[] {
  const albums = stubAlbums();
  const index = albums.findIndex((a) => a.id === albumId);
  if (index < 0) return [];
  const start = albums.slice(0, index).reduce((n, a) => n + a.assetCount, 0);
  return stubAssets()
    .slice(start, start + albums[index]!.assetCount)
    .map((a) => a.id);
}

export class ImmichStubClient extends ImmichClient {
  status(): Promise<MediaLibraryStatus> {
    return Promise.resolve({
      ok: true,
      version: "0.0.0-stub",
      errorCode: null,
      mode: "stub",
      smartSearch: false,
    });
  }

  search(query: MediaLibrarySearchQuery): Promise<MediaLibrarySearchResult> {
    const page = query.page ?? 1;
    const size = query.size ?? 50;
    if (!Number.isInteger(page) || page < 1)
      throw new ImmichApiError("invalid_query", "page must be 1 or more");
    if (!Number.isInteger(size) || size < 1 || size > 200)
      throw new ImmichApiError("invalid_query", "size must be 1 to 200");
    const words = query.text?.trim().toLowerCase();
    const name = query.fileName?.trim().toLowerCase();
    const desc = query.description?.trim().toLowerCase();
    const after = query.takenAfter ? Date.parse(query.takenAfter) : undefined;
    const before = query.takenBefore
      ? Date.parse(query.takenBefore)
      : undefined;
    if (Number.isNaN(after) || Number.isNaN(before))
      throw new ImmichApiError("invalid_query", "a date is not a date");
    // like the real search: several albums narrow it to the pictures in ALL of them; an album it does not know is refused as the library does
    // (album_not_found), not an empty page
    const known = new Set(stubAlbums().map((a) => a.id));
    if ((query.albumIds ?? []).some((id) => !known.has(id)))
      throw new ImmichApiError(
        "album_not_found",
        "the album is not in the library",
      );
    const inAlbums = (query.albumIds ?? []).map(
      (id) => new Set(stubAlbumAssetIds(id)),
    );
    // newest first, as the real metadata search answers
    const all = stubAssets()
      .filter((a) => {
        const taken = Date.parse(a.takenAt);
        return (
          (!words ||
            `${a.fileName} ${a.description ?? ""}`
              .toLowerCase()
              .includes(words)) &&
          (!name || a.fileName.toLowerCase().includes(name)) &&
          (!desc || (a.description ?? "").toLowerCase().includes(desc)) &&
          inAlbums.every((members) => members.has(a.id)) &&
          (!query.type || a.type === query.type) &&
          (!query.city || a.city === query.city) &&
          (!query.country || a.country === query.country) &&
          (after === undefined || taken >= after) &&
          (before === undefined || taken <= before)
        );
      })
      .sort((a, b) =>
        query.order === "asc"
          ? a.takenAt.localeCompare(b.takenAt)
          : b.takenAt.localeCompare(a.takenAt),
      );
    const start = (page - 1) * size;
    const items = all.slice(start, start + size);
    return Promise.resolve({
      items,
      // like the real client: what the pages show so far, exact only on the last page; an empty page past the end knows nothing
      total: items.length === 0 ? 0 : start + items.length,
      totalIsExact: start + size >= all.length,
      page,
      nextPage: start + size < all.length ? page + 1 : null,
    });
  }

  asset(id: string): Promise<MediaLibraryAsset> {
    const found = stubAssets().find((a) => a.id === id);
    return found
      ? Promise.resolve(found)
      : Promise.reject(
          new ImmichApiError("not_found", "the asset is not in the library"),
        );
  }

  /**
   * A drawn placeholder (an SVG with a colour from the asset's position and a "DEMO" caption): nothing of a real picture, nothing the
   * caller sent. A video's placeholder says VIDEO. An id that is not one of the invented assets is `not_found`, like a deleted asset.
   */
  thumbnail(
    id: string,
    size: MediaLibraryThumbnailSize,
  ): Promise<MediaLibraryImage> {
    const index = stubAssets().findIndex((a) => a.id === id);
    if (index < 0)
      return Promise.reject(
        new ImmichApiError("not_found", "the asset is not in the library"),
      );
    const asset = stubAssets()[index]!;
    const [w, h] = size === "preview" ? [1024, 768] : [250, 188];
    const hue = (index * 47) % 360;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
      `<rect width="100%" height="100%" fill="hsl(${hue} 55% 42%)"/>` +
      `<text x="50%" y="50%" fill="white" font-family="sans-serif" font-size="${Math.round(h / 7)}" text-anchor="middle">` +
      `DEMO ${asset.type === "VIDEO" ? "VIDEO" : "FOTO"} ${index + 1}</text></svg>`;
    return Promise.resolve({
      bytes: Buffer.from(svg, "utf8"),
      contentType: "image/svg+xml",
    });
  }

  /** The invented original of an invented photo (`stubOriginalJpeg`); anything else (a video) or an id that is not one of the invented assets is `not_found`. */
  original(id: string): Promise<MediaLibraryOriginal> {
    const asset = stubAssets().find((a) => a.id === id);
    if (!asset || asset.type !== "IMAGE")
      return Promise.reject(
        new ImmichApiError("not_found", "the asset is not in the library"),
      );
    return Promise.resolve({
      bytes: stubOriginalJpeg(),
      contentType: "image/jpeg",
    });
  }

  /**
   * The invented videos have no picture to play: the stub answers what the live library answers for a video it has no transcoded copy of
   * (its original, here not a playable type), so the screen shows its "no playable copy yet" line on the demo data. A photo, or an id
   * that is not one of the invented assets, is `not_found`, as the library answers for an asset that is not a video.
   */
  videoPlayback(
    id: string,
    _range: string | null,
  ): Promise<MediaLibraryVideoStream> {
    const asset = stubAssets().find((a) => a.id === id);
    if (!asset || asset.type !== "VIDEO")
      return Promise.reject(
        new ImmichApiError(
          "not_found",
          "the asset is not a video in the library",
        ),
      );
    const bytes = new TextEncoder().encode("DEMO VIDEO");
    let cancelled = false;
    return Promise.resolve({
      status: 200,
      contentType: "application/octet-stream",
      contentLength: bytes.length,
      contentRange: null,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          if (!cancelled) controller.enqueue(bytes);
          controller.close();
        },
      }),
      cancel: () => {
        cancelled = true;
      },
    });
  }

  albums(): Promise<MediaLibraryAlbum[]> {
    return Promise.resolve(stubAlbums());
  }

  albumsOfAsset(assetId: string): Promise<string[]> {
    return Promise.resolve(
      stubAlbums()
        .filter((a) => stubAlbumAssetIds(a.id).includes(assetId))
        .map((a) => a.id),
    );
  }

  album(id: string): Promise<MediaLibraryAlbum> {
    const found = stubAlbums().find((a) => a.id === id);
    return found
      ? Promise.resolve(found)
      : Promise.reject(
          new ImmichApiError("not_found", "the album is not in the library"),
        );
  }

  /** The links this double made (by library id): what `deleteSharedLink` removes. Nothing here reaches a library. */
  readonly sharedLinks = new Map<string, MediaLibraryShareRequest>();

  createSharedLink(
    request: MediaLibraryShareRequest,
  ): Promise<MediaLibrarySharedLink> {
    if (request.albumId !== undefined) {
      if (!stubAlbums().some((a) => a.id === request.albumId))
        return Promise.reject(
          new ImmichApiError("invalid_query", "an album is not in the library"),
        );
      const id = randomUUID();
      this.sharedLinks.set(id, request);
      return Promise.resolve({
        id,
        key: randomBytes(16).toString("base64url"),
      });
    }
    const known = new Set(stubAssets().map((a) => a.id));
    const missing = (request.assetIds ?? []).find((id) => !known.has(id));
    if (missing !== undefined)
      return Promise.reject(
        new ImmichApiError("invalid_query", "a picture is not in the library"),
      );
    const id = randomUUID();
    this.sharedLinks.set(id, request);
    return Promise.resolve({ id, key: randomBytes(16).toString("base64url") });
  }

  deleteSharedLink(id: string): Promise<void> {
    return this.sharedLinks.delete(id)
      ? Promise.resolve()
      : Promise.reject(
          new ImmichApiError("not_found", "the link is not in the library"),
        );
  }
  /** The invented assets lie in no NAS folder: a path search finds nothing, so a stub project page is empty, not made up. */
  searchByPath(
    _pathPart: string,
    page: number,
    _size: number,
  ): Promise<MediaLibraryPathPage> {
    return Promise.resolve({
      items: [],
      total: 0,
      totalIsExact: true,
      page,
      nextPage: null,
    });
  }

  /** An invented asset's path is an upload's (no library), so it belongs to no project. */
  async assetSource(id: string): Promise<MediaLibraryAssetSource> {
    const asset = await this.asset(id);
    return {
      asset,
      originalPath: `upload/stub/${asset.fileName}`,
      libraryId: null,
    };
  }
}
