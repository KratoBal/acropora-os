/**
 * THE SCHEDULED TAGGING'S SWITCHES (task mediatar-ai-cimkezes, plan point 5), read once at the start.
 *
 *   MEDIA_TAGGING_ENABLED       exactly `true` turns the scheduled run on; anything else, including empty, leaves it off. OFF by
 *                               default: every picture it sends goes to the AI provider, and pictures with people are not to be sent
 *                               before the owner decides (plan point 6). acrobot turns it on on the stage.
 *   MEDIA_TAGGING_DAILY_IMAGES  how many pictures the scheduled rounds may send in one Budapest day, 1 to 200; empty means 50. A value
 *                               that is not a whole number in range keeps the run OFF and says why: it is never clamped (a typo of
 *                               5000 must not become 200 quietly). The paid call ceiling of all tagging (200 a day) still applies.
 */
export const MEDIA_TAGGING_ENABLED_ENV = "MEDIA_TAGGING_ENABLED";
export const MEDIA_TAGGING_DAILY_IMAGES_ENV = "MEDIA_TAGGING_DAILY_IMAGES";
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
