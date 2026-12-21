import { ConflictException } from "@nestjs/common";

/**
 * THE ONE SWITCH FOR EVERY UNAS -> OS WRITE (T7 of the switchover plan, card b7b882ec, acrobot 77139 and 77141).
 *
 * At the switchover the UNAS import has to stop for real, not by assumption (Balázs, 2026-09-04). Each scheduler has its own
 * `*_ENABLED` flag, but the manual paths (the "Szinkron" and "Rendelés frissítése" buttons, the points sync, the catalogue import,
 * the CLIs) never read those flags: one click after the switchover would write UNAS data into the OS again.
 *
 * `UNAS_IMPORT=off` stops all of them: the schedulers do not start (their config reads this switch), and every manual entry point
 * answers 409 with a readable message instead of stopping silently. Unset or `on`: today's behaviour, the per-scheduler flags decide.
 * The OS -> UNAS paths (stock push, store points on the UNAS balance, the webshop's UNAS login check) are NOT behind this switch:
 * they keep their own flags, some of them have to live after the switchover.
 *
 * Any other value is a configuration error and fails the start, like the schedulers' own invalid intervals.
 */
export type UnasImportState = "on" | "off";

export function unasImportState(
  environment: NodeJS.ProcessEnv = process.env,
): UnasImportState {
  const value = environment.UNAS_IMPORT?.trim().toLowerCase();
  if (!value || value === "on") return "on";
  if (value === "off") return "off";
  throw new Error("INVALID_UNAS_IMPORT");
}

export const UNAS_IMPORT_OFF_MESSAGE =
  "Az UNAS-import ki van kapcsolva (UNAS_IMPORT=off): a UNAS-ból nem kerül adat az OS-be, sem ütemezve, sem kézzel.";

/** The gate of a manual UNAS -> OS entry point: off is a 409 with a sentence, never a silent no-op. */
export function assertUnasImportOn(
  environment: NodeJS.ProcessEnv = process.env,
): void {
  if (unasImportState(environment) === "off")
    throw new ConflictException(UNAS_IMPORT_OFF_MESSAGE);
}

/** The gate of a UNAS -> OS command line run: off prints the sentence and exits 1, before any database or UNAS call. */
export function exitIfUnasImportOff(
  environment: NodeJS.ProcessEnv = process.env,
): void {
  if (unasImportState(environment) === "on") return;
  console.error(UNAS_IMPORT_OFF_MESSAGE);
  process.exit(1);
}
