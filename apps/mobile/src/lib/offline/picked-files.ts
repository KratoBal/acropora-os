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
