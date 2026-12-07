import { ImmichApiError } from "./immich-api.error.js";
import { ImmichClient } from "./immich.client.js";
import type {
  MediaAsset,
  MediaSearchQuery,
  MediaSearchResult,
  MediaServerStatus,
} from "./immich.types.js";

const CITIES = ["Budapest", "Szeged", "Debrecen"] as const;
const SUBJECTS = [
  "Acropora",
  "Zoanthus",
  "Euphyllia",
  "Clownfish",
  "Nano akvarium",
  "Szivattyu",
] as const;

function pad(n: number, len = 12): string {
  return String(n).padStart(len, "0");
}

/**
 * THE TEST DOUBLE: sixty invented assets (a mix of photos and videos, three cities, six subjects, spread over 2026), answered with the
 * same filters and paging the real client offers. It exists so the menu, the search screen and the tests run without a library, and
 * so a developer sees something before the stage Immich is up. It carries NO real file, name or place of the shop.
 */
export function stubAssets(): MediaAsset[] {
  return Array.from({ length: 60 }, (_, i) => {
    const subject = SUBJECTS[i % SUBJECTS.length]!;
    const video = i % 7 === 0;
    const month = String((i % 12) + 1).padStart(2, "0");
    const day = String((i % 27) + 1).padStart(2, "0");
    return {
      id: `00000000-0000-4000-8000-${pad(i + 1)}`,
      type: video ? "VIDEO" : "IMAGE",
      fileName: `${subject.replace(/\s/g, "_")}_${pad(i + 1, 4)}.${video ? "mp4" : "jpg"}`,
      takenLocal: `2026-${month}-${day}T10:${String(i % 60).padStart(2, "0")}:00.000`,
      width: video ? 1920 : 4032,
      height: video ? 1080 : 3024,
      durationMs: video ? 12_000 + i * 100 : null,
      fileSizeBytes: video ? 24_000_000 + i : 4_000_000 + i,
      city: CITIES[i % CITIES.length]!,
      country: "Magyarorszag",
      description: `Demo: ${subject}`,
      isFavorite: i % 10 === 0,
      isOffline: false,
    } satisfies MediaAsset;
  });
}

export class ImmichStubClient extends ImmichClient {
  status(): Promise<MediaServerStatus> {
    return Promise.resolve({
      reachable: true,
      version: "0.0.0-stub",
      mode: "stub",
    });
  }

  search(query: MediaSearchQuery): Promise<MediaSearchResult> {
    const page = query.page ?? 1;
    const size = query.size ?? 50;
    if (!Number.isInteger(page) || page < 1)
      throw new ImmichApiError("INVALID_QUERY", "page must be 1 or more");
    if (!Number.isInteger(size) || size < 1 || size > 200)
      throw new ImmichApiError("INVALID_QUERY", "size must be 1 to 200");
    const words = query.text?.trim().toLowerCase();
    const name = query.fileName?.trim().toLowerCase();
    const after = query.takenAfter ? Date.parse(query.takenAfter) : undefined;
    const before = query.takenBefore
      ? Date.parse(query.takenBefore)
      : undefined;
    if (Number.isNaN(after) || Number.isNaN(before))
      throw new ImmichApiError("INVALID_QUERY", "a date is not a date");
    // newest first, as the real metadata search answers
    const all = stubAssets()
      .filter((a) => {
        const taken = Date.parse(a.takenLocal);
        return (
          (!words ||
            `${a.fileName} ${a.description ?? ""}`
              .toLowerCase()
              .includes(words)) &&
          (!name || a.fileName.toLowerCase().includes(name)) &&
          (!query.type || a.type === query.type) &&
          (!query.city || a.city === query.city) &&
          (!query.country || a.country === query.country) &&
          (after === undefined || taken >= after) &&
          (before === undefined || taken <= before)
        );
      })
      .sort((a, b) => b.takenLocal.localeCompare(a.takenLocal));
    const start = (page - 1) * size;
    return Promise.resolve({
      items: all.slice(start, start + size),
      total: all.length,
      page,
      nextPage: start + size < all.length ? page + 1 : null,
    });
  }
}
