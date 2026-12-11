/**
 * THE AI TAGGING'S STATUS, AS THE MEDIATÁR SHOWS IT (task mediatar-cimkezes-allapot; Balázs switched the tagging on to "le tudjuk merni
 * milyen hatekonysaggal dolgozik", OS thread, msg 1579572481528823818). The shapes of three read-only routes, and the stop reasons in
 * Hungarian. Counts and tokens only: no price, because the OS has no agreed token price to multiply by.
 */

/** `GET /mediatar/tagging/usage`: today's (Budapest) paid tagging calls and tokens against the daily call ceiling. */
export interface MediaTaggingUsageToday {
  day: string;
  calls: number;
  /** The paid call ceiling of ALL tagging, a day (the code's 200). */
  limit: number;
  inputTokens: number;
  outputTokens: number;
  /**
   * The SCHEDULED rounds' own share of the day (`MEDIA_TAGGING_DAILY_IMAGES`, task os-mediatar-cimkezes-albumok): null when the scheduled
   * tagging is off. It is part of `limit`, not a second ceiling: the panel writes both, so the two numbers are not read as a contradiction.
   */
  scheduledDaily: number | null;
}

/** One scheduled round of `GET /mediatar/tagging/batches` (newest first, 30). */
export interface MediaTaggingBatchSummary {
  day: string;
  startedAt: string;
  finishedAt: string | null;
  /** Pictures the round looked at in the album (whole pages, newest first). */
  considered: number;
  alreadyDone: number;
  sent: number;
  done: number;
  refused: number;
  failed: number;
  skipped: number;
  inputTokens: number;
  outputTokens: number;
  stopReason: string | null;
}

/**
 * `GET /mediatar/tagging/progress`: how far the album is. `remaining` is an ESTIMATE: the album's picture count (from the library) minus
 * the pictures the AI finished with (a DONE or REFUSED run). A picture a person already tagged is skipped by the rounds too, and a
 * picture taken out of the album after its run still counts as processed, so the true number can differ either way. Two more
 * (barracuda 68618): a picture parked after its third failed call never becomes DONE or REFUSED, so the remainder does not reach 0 while
 * there is one; and `processed` does not look at the album, so if `MEDIA_TAGGING_ALBUM_ID` is ever moved to another album, the old
 * album's processed pictures are subtracted from the new one's count.
 */
export type MediaTaggingProgress =
  | { albumSet: false; processed: number }
  | {
      albumSet: true;
      /** The switched-on albums' names, joined (null when the library could not name one). */
      albumName: string | null;
      /** The switched-on albums' pictures together (null when the library could not count one). */
      albumAssetCount: number | null;
      processed: number;
      remaining: number | null;
      /** The library's error code when it could not say an album's size; then the count and the remainder are null. */
      libraryError: string | null;
      /** Per switched-on album (task os-mediatar-cimkezes-albumok): its name and picture count, null when the library could not say. */
      albums: {
        albumId: string;
        name: string | null;
        assetCount: number | null;
      }[];
    };

/**
 * ONE ALBUM'S TAGGING SWITCH (task os-mediatar-cimkezes-albumok; Balázs 2026-12-11 10:14:17 UTC, msg 1580890462011531275): the library's
 * albums, each ON or OFF for the tagging. `source`: `SWITCH` a person set it (the row), `DEFAULT` the album of MEDIA_TAGGING_ALBUM_ID with no
 * row yet (ON), `NONE` never switched (OFF). `uploadAlbum`: the album the OS uploads into; ON means every uploaded picture goes to the AI
 * provider, people on it or not, and the screen says so beside it.
 */
export interface MediaTaggingAlbumSetting {
  albumId: string;
  /** The library's name, else the name recorded at the last switch (null when neither is known). */
  name: string | null;
  /** Pictures and videos in the album, from the library (null when it could not answer, or the album is gone). */
  assetCount: number | null;
  /** The library still has the album (false: a switched album the library no longer lists). */
  inLibrary: boolean;
  enabled: boolean;
  source: "SWITCH" | "DEFAULT" | "NONE";
  uploadAlbum: boolean;
  changedAt: string | null;
  reason: string | null;
}

/** `GET /mediatar/tagging/albums`: every album with its switch; the library's error code when it could not list its albums. */
export interface MediaTaggingAlbumsResponse {
  albums: MediaTaggingAlbumSetting[];
  libraryError: string | null;
}

/** `PUT /mediatar/tagging/albums/:albumId`: the switch and a person's reason for the log (3 to 500 characters). */
export interface MediaTaggingAlbumSetInput {
  enabled: boolean;
  reason: string;
}

export const MEDIA_TAGGING_ALBUM_REASON_MIN = 3;
export const MEDIA_TAGGING_ALBUM_REASON_MAX = 500;

const STOP_REASON_TEXT: Record<string, string> = {
  BUDGET: "Elérte a kör vagy a nap képkeretét.",
  CEILING: "Elérte a fizetős hívások napi plafonját.",
  RATE_LIMITED:
    "Az AI szolgáltatás percenkénti korlátjába ütközött; a kép nem ment el, a következő kör folytatja.",
  NOTHING_NEW: "Az album végéig nem talált új képet: mind fel volt dolgozva.",
  LIBRARY_END: "Az album végére ért.",
  SCAN_LIMIT: "Elérte a vizsgálati határt (1000 kép) a keret kimerítése előtt.",
  NOT_CONFIGURED:
    "A címkézés nincs bekapcsolva, vagy az AI szolgáltatás nincs beállítva.",
  NO_ALBUM: "Nincs bekapcsolt címkézendő album: nem küldött képet.",
  ERROR: "Hiba miatt leállt.",
};

/** A round's stop reason as a Hungarian sentence; the library's errors (`IMMICH_<CODE>`) name their code; a round still open says so. */
export function mediaTaggingStopReasonText(reason: string | null): string {
  if (reason === null) return "Még fut, vagy nem zárult le.";
  const known = STOP_REASON_TEXT[reason];
  if (known) return known;
  // the library answered, the album is gone (a deleted album, or a key that may not read it: #3294); not "did not answer"
  if (reason === "IMMICH_ALBUM_NOT_FOUND")
    return "A címkézendő album nem található a fotótárban.";
  if (reason.startsWith("IMMICH_"))
    return `A fotótár nem válaszolt (${reason.slice("IMMICH_".length).toLowerCase()}).`;
  return `Ismeretlen ok: ${reason}.`;
}
