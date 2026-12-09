import { MEDIA_PROJECT_FOLDERS } from "@acropora/types";
import { describe, expect, it } from "vitest";

import {
  PROJECT_FOLDER_KEEP,
  emptyEntriesZip,
  projectFolderZip,
  projectFolderZipEntries,
} from "./media-project-zip";

/*
  A PROJEKTMAPPA ZIP-JE (kártya 763fc725). Mitől piros: a zip nem a sablon 11 almappáját hozza (a `MEDIA_PROJECT_FOLDERS`-ből, egy
  forrás), vagy más sorrendben; a gyökere nem a projekt mappaneve; egy bejegyzésnek tartalma van, tömörített, futtatható kiterjesztésű,
  vagy a gyökeren kívülre mutat; a fejlécek nem állnak össze érvényes zippé (a központi könyvtár és a helyi fejlécek nem egyeznek).
  Az olvasó itt a teszt sajátja, nem a modulé: a zip formátumát a modultól függetlenül méri.
*/
const CODE = "2026-12-kalcium-alapok";

interface Entry {
  name: string;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  externalAttrs: number;
  madeBy: number;
  localOffset: number;
}

/** The central directory, read from the end of central directory record, with every local header checked against it. */
function readZip(bytes: Uint8Array): Entry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const endAt = bytes.byteLength - 22;
  expect(view.getUint32(endAt, true)).toBe(0x06054b50);
  const count = view.getUint16(endAt + 10, true);
  const centralSize = view.getUint32(endAt + 12, true);
  const centralAt = view.getUint32(endAt + 16, true);
  expect(centralAt + centralSize).toBe(endAt);
  const decoder = new TextDecoder();
  const entries: Entry[] = [];
  let at = centralAt;
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    const entry: Entry = {
      madeBy: view.getUint16(at + 4, true),
      method: view.getUint16(at + 10, true),
      crc: view.getUint32(at + 16, true),
      compressed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      externalAttrs: view.getUint32(at + 38, true),
      localOffset: view.getUint32(at + 42, true),
      name: decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)),
    };
    // the local header says the same name, method and size
    const local = entry.localOffset;
    expect(view.getUint32(local, true)).toBe(0x04034b50);
    expect(view.getUint16(local + 8, true)).toBe(entry.method);
    expect(view.getUint32(local + 22, true)).toBe(entry.size);
    const localName = view.getUint16(local + 26, true);
    expect(
      decoder.decode(bytes.subarray(local + 30, local + 30 + localName)),
    ).toBe(entry.name);
    entries.push(entry);
    at += 46 + nameLength + extra + comment;
  }
  expect(at).toBe(endAt);
  return entries;
}

describe("the project folder's zip (card 763fc725)", () => {
  it("its entries are the project's folder, then each of the template's folders in order, each with an empty .keep", () => {
    const { fileName, bytes } = projectFolderZip(
      CODE,
      new Date(2026, 11, 9, 13, 0, 0),
    );
    expect(fileName).toBe(`${CODE}.zip`);
    const names = readZip(bytes).map((e) => e.name);
    expect(names).toEqual([
      `${CODE}/`,
      ...MEDIA_PROJECT_FOLDERS.flatMap((f) => [
        `${CODE}/${f}/`,
        `${CODE}/${f}/${PROJECT_FOLDER_KEEP}`,
      ]),
    ]);
    // the eleven of the template, no more, no less
    expect(names.filter((n) => n.endsWith("/")).length).toBe(
      MEDIA_PROJECT_FOLDERS.length + 1,
    );
    expect(MEDIA_PROJECT_FOLDERS.length).toBe(11);
  });

  it("every entry is empty and stored; folders carry the directory attribute; nothing can be executable or lie outside the root", () => {
    const entries = readZip(projectFolderZip(CODE).bytes);
    for (const e of entries) {
      expect([e.method, e.crc, e.compressed, e.size]).toEqual([0, 0, 0, 0]);
      // made by MS-DOS: no Unix mode bits, so no execute bit can be set
      expect(e.madeBy >> 8).toBe(0);
      expect(e.externalAttrs).toBe(e.name.endsWith("/") ? 0x10 : 0x20);
      expect(e.name.startsWith(`${CODE}/`)).toBe(true);
      expect(e.name).not.toMatch(/(^|\/)\.\.(\/|$)|^\/|\\/);
      expect(e.name).not.toMatch(
        /\.(command|sh|app|tool|scpt|exe|bat|js|py)$/i,
      );
    }
  });

  it("only a project code can be the root: a path, a dot-dot or an empty code is refused before anything is written", () => {
    for (const bad of [
      "",
      "../2026-12-x",
      "2026/2026-12-x",
      "2026-12-X",
      "x",
      "2026-13-x",
    ])
      expect(() => projectFolderZipEntries(bad)).toThrow();
  });

  it("the writer is the general one: an empty name list is a valid empty zip", () => {
    expect(readZip(emptyEntriesZip([], new Date()))).toEqual([]);
  });
});
