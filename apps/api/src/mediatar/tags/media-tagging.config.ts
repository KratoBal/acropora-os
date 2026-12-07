/**
 * THE SCHEDULED TAGGING'S SWITCHES (task mediatar-ai-cimkezes, plan point 5), read once at the start.
 *
 *   MEDIA_TAGGING_ENABLED       exactly `true` turns the scheduled run on; anything else, including empty, leaves it off. OFF by
 *                               default: every picture it sends goes to the AI provider, and pictures with people are not to be sent
 *                               before the owner decides (plan point 6). acrobot turns it on on the stage.
 *   MEDIA_TAGGING_DAILY_IMAGES  how many pictures the scheduled rounds may send in one Budapest day, 1 to 200; empty means 50. A value
 *                               that is not a whole number in range keeps the run OFF and says why: it is never clamped (a typo of
 *                               5000 must not become 200 quietly). The paid call ceiling of all tagging (200 a day) still applies.
 *   MEDIA_TAGGING_ALBUM_ID      the ONE Immich album whose pictures may be tagged, the scheduled run and a person's run alike
 *                               (task os-mediatar-cimkezes-arc-szuro, acrobot 68398). Empty or not a UUID: no picture goes out at all.
 *                               WHY AN ALBUM: pictures with people must not reach the AI provider before the owner decides, and our
 *                               key cannot read Immich's face data (face.read 403; the people field lists only the viewer's own
 *                               persons). A person who puts a picture into this album is the one who says it has no people on it.
 */
export const MEDIA_TAGGING_ENABLED_ENV = "MEDIA_TAGGING_ENABLED";
export const MEDIA_TAGGING_DAILY_IMAGES_ENV = "MEDIA_TAGGING_DAILY_IMAGES";
export const MEDIA_TAGGING_ALBUM_ENV = "MEDIA_TAGGING_ALBUM_ID";
/** The Nest token of the tagging album's id (`string | null`), read once from the environment by the module. */
export const MEDIA_TAGGING_ALBUM = Symbol("MEDIA_TAGGING_ALBUM");
export const DEFAULT_DAILY_IMAGES = 50;
export const MAX_DAILY_IMAGES = 200;

export type MediaTaggingSchedule =
  { mode: "off"; reason: string | null } | { mode: "on"; dailyImages: number };

export function mediaTaggingSchedule(
  environment: NodeJS.ProcessEnv = process.env,
): MediaTaggingSchedule {
  if (environment[MEDIA_TAGGING_ENABLED_ENV] !== "true")
    return { mode: "off", reason: null };
  const raw = environment[MEDIA_TAGGING_DAILY_IMAGES_ENV]?.trim();
  if (!raw) return { mode: "on", dailyImages: DEFAULT_DAILY_IMAGES };
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(value) || value < 1 || value > MAX_DAILY_IMAGES)
    return {
      mode: "off",
      reason: `${MEDIA_TAGGING_DAILY_IMAGES_ENV} must be a whole number from 1 to ${MAX_DAILY_IMAGES}`,
    };
  return { mode: "on", dailyImages: value };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MediaTaggingAlbum =
  { albumId: string } | { albumId: null; reason: string };

/** The album the tagging may take pictures from. Never a default: without a valid id nothing is sent, and the reason says why. */
export function mediaTaggingAlbum(
  environment: NodeJS.ProcessEnv = process.env,
): MediaTaggingAlbum {
  const raw = environment[MEDIA_TAGGING_ALBUM_ENV]?.trim();
  if (!raw)
    return {
      albumId: null,
      reason: `${MEDIA_TAGGING_ALBUM_ENV} is not set: no picture is sent`,
    };
  if (!UUID.test(raw))
    return {
      albumId: null,
      reason: `${MEDIA_TAGGING_ALBUM_ENV} is not an album id (a UUID): no picture is sent`,
    };
  return { albumId: raw.toLowerCase() };
}
