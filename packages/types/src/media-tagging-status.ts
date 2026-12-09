/**
 * THE AI TAGGING'S STATUS, AS THE MEDIATÁR SHOWS IT (task mediatar-cimkezes-allapot; Balázs switched the tagging on to "le tudjuk merni
 * milyen hatekonysaggal dolgozik", OS thread, msg 1579572481528823818). The shapes of three read-only routes, and the stop reasons in
 * Hungarian. Counts and tokens only: no price, because the OS has no agreed token price to multiply by.
 */

/** `GET /mediatar/tagging/usage`: today's (Budapest) paid tagging calls and tokens against the daily call ceiling. */
export interface MediaTaggingUsageToday {
  day: string;
  calls: number;
  limit: number;
  inputTokens: number;
  outputTokens: number;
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
      albumName: string | null;
      albumAssetCount: number | null;
      processed: number;
      remaining: number | null;
      /** The library's error code when it could not say the album's size; then the count and the remainder are null. */
      libraryError: string | null;
    };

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
  NO_ALBUM: "Nincs kijelölt címkézendő album: nem küldött képet.",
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
