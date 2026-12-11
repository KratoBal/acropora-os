/**
 * THE AQUAWIZ IMPORT'S SETTINGS, read in one place, with the reason (the shape of the GLS Gmail pull's settings, for the same reason: a
 * switch that only accepts one exact string and says nothing while off hides weeks of not running).
 *
 *   AQUAWIZ_SYNC_ENABLED            true / false. ABSENT MEANS OFF. Anything else is off AND reported as unrecognised, with the state shown
 *                                   the same way in the start-up log and the status endpoint.
 *   AQUAWIZ_SYNC_INTERVAL_MINUTES   default 60 (15..1440): the cloud is unofficial and its rate limit is unknown, so the floor is the
 *                                   slowest of the two public clients (15 minutes).
 */

export type AquaWizSyncSwitch =
  { on: true } | { on: false; reason: "NOT_SET" | "OFF" | "UNRECOGNISED" };

export function aquawizSyncSwitch(raw: string | undefined): AquaWizSyncSwitch {
  if (raw === undefined || raw.trim() === "")
    return { on: false, reason: "NOT_SET" };
  const value = raw.trim().toLowerCase();
  if (value === "true") return { on: true };
  if (value === "false") return { on: false, reason: "OFF" };
  return { on: false, reason: "UNRECOGNISED" };
}

export function aquawizSyncIntervalMinutes(
  environment: NodeJS.ProcessEnv = process.env,
): number {
  const raw = environment.AQUAWIZ_SYNC_INTERVAL_MINUTES?.trim();
  if (!raw) return 60;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 15 && value <= 1440
    ? value
    : 60;
}

/** The one sentence the log and the status endpoint both use. */
export function describeAquaWizSyncState(
  switchState: AquaWizSyncSwitch,
  intervalMinutes: number,
): string {
  if (!switchState.on) {
    const why = {
      NOT_SET: "AQUAWIZ_SYNC_ENABLED is not set",
      OFF: "AQUAWIZ_SYNC_ENABLED is false",
      UNRECOGNISED:
        "AQUAWIZ_SYNC_ENABLED is set to something that is neither true nor false",
    }[switchState.reason];
    return `AquaWiz sync disabled (${why})`;
  }
  return `AquaWiz sync enabled (${intervalMinutes} min)`;
}
