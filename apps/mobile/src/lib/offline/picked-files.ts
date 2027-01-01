/**
 * WHICH PICKED FILES MAY BE DELETED.
 *
 * The image and document pickers copy what was chosen into the app cache. A
 * queued photo is uploaded from that very copy, so a file that a queue row or an
 * unfinished form still names must stay.
 *
 * No imports: measured under `node --test`.
 */
export const PICKER_DIRECTORIES = ["ImagePicker", "DocumentPicker"] as const;

export function isFileReferenced(
  name: string,
  references: readonly string[],
): boolean {
  const encoded = encodeURIComponent(name);
  return references.some(
    (text) => text.includes(name) || text.includes(encoded),
  );
}

/**
 * A file picked a few minutes ago may belong to a save that is still on its way:
 * if that fails, the queue row it creates names this file. An unknown time counts
 * as recent, so nothing is deleted on a guess.
 */
export const PICKED_FILE_GRACE_MS = 10 * 60 * 1000;

export function isRecentlyPicked(
  modifiedAtMs: number | null | undefined,
  nowMs: number,
): boolean {
  return (
    typeof modifiedAtMs !== "number" ||
    nowMs - modifiedAtMs < PICKED_FILE_GRACE_MS
  );
}
