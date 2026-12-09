import { MEDIA_PROJECT_FOLDERS, isMediaProjectCode } from "@acropora/types";

/**
 * A PROJEKTMAPPA SABLONJA ZIP-KÉNT (kártya 763fc725). Az OS nem ír a NAS-ra, ezért a projekt mappáját kézzel kell létrehozni; a zip ezt
 * egy kicsomagolásra rövidíti. A gyökere a projekt mappaneve (a kódja), benne a sablon 11 almappája, a `MEDIA_PROJECT_FOLDERS` sorrendjében
 * (egy forrás: ugyanez a lista áll a típusokban és a projektlapon). Minden almappában egy üres, rejtett `.keep` fájl áll: az üres
 * mappa-bejegyzést nem minden kicsomagoló tartja meg, a fájlt igen, és a Finder rejtett fájlként nem mutatja. A zipben csak mappák és
 * üres fájlok vannak: nincs futtatható fájl, nincs tartalom, nincs útvonal a gyökeren kívül.
 */
export const PROJECT_FOLDER_KEEP = ".keep";

/** A zip bejegyzései sorrendben: a gyökér, majd minden almappa és benne a `.keep`. Csak projektkódra (nincs `/`, nincs `..`). */
export function projectFolderZipEntries(code: string): string[] {
  // the types' one rule of a code (barracuda on #3355): a copy of it here would drift
  if (!isMediaProjectCode(code)) throw new Error(`not a project code: ${code}`);
  return [
    `${code}/`,
    ...MEDIA_PROJECT_FOLDERS.flatMap((folder) => [
      `${code}/${folder}/`,
      `${code}/${folder}/${PROJECT_FOLDER_KEEP}`,
    ]),
  ];
}

/** Az MS-DOS idő és dátum, ahogy a zip fejléce tárolja (helyi idő, két másodperces lépés). */
function dosDateTime(at: Date): { time: number; date: number } {
  return {
    time:
      (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1),
    date:
      ((Math.max(at.getFullYear(), 1980) - 1980) << 9) |
      ((at.getMonth() + 1) << 5) |
      at.getDate(),
  };
}

/**
 * EGY ZIP, AMIBEN CSAK ÜRES BEJEGYZÉSEK VANNAK: a `/`-re végződő név mappa, a többi üres fájl. Tárolt mód (nincs tömörítés), a CRC és a
 * méret mind nulla, ezért nem kell hozzá tömörítő könyvtár. Tartalommal bíró fájlt ez a függvény szándékosan nem tud írni.
 */
export function emptyEntriesZip(
  names: readonly string[],
  at: Date,
): Uint8Array {
  const encoder = new TextEncoder();
  const { time, date } = dosDateTime(at);
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const name of names) {
    const bytes = encoder.encode(name);
    const isDir = name.endsWith("/");
    const local = new DataView(new ArrayBuffer(30 + bytes.length));
    local.setUint32(0, 0x04034b50, true); // local file header
    local.setUint16(4, 20, true); // version needed: 2.0
    local.setUint16(6, 0x0800, true); // the name is UTF-8
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    // CRC-32, compressed and uncompressed size: all zero, every entry is empty
    local.setUint16(26, bytes.length, true);
    local.setUint16(28, 0, true); // no extra field
    new Uint8Array(local.buffer).set(bytes, 30);
    const central = new DataView(new ArrayBuffer(46 + bytes.length));
    central.setUint32(0, 0x02014b50, true); // central directory header
    central.setUint16(4, 20, true); // made by: MS-DOS, 2.0 (no Unix mode bits: nothing can be executable)
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0800, true);
    central.setUint16(10, 0, true);
    central.setUint16(12, time, true);
    central.setUint16(14, date, true);
    central.setUint16(28, bytes.length, true);
    central.setUint32(38, isDir ? 0x10 : 0x20, true); // MS-DOS attribute: directory, or archive
    central.setUint32(42, offset, true);
    new Uint8Array(central.buffer).set(bytes, 46);
    locals.push(new Uint8Array(local.buffer));
    centrals.push(new Uint8Array(central.buffer));
    offset += local.byteLength;
  }
  const centralSize = centrals.reduce((sum, c) => sum + c.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); // end of central directory
  end.setUint16(8, names.length, true);
  end.setUint16(10, names.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let position = 0;
  for (const part of [...locals, ...centrals, new Uint8Array(end.buffer)]) {
    out.set(part, position);
    position += part.byteLength;
  }
  return out;
}

/** A projekt mappájának sablonja zip-ként, a fájl nevével (`<kód>.zip`). */
export function projectFolderZip(
  code: string,
  at: Date = new Date(),
): { fileName: string; bytes: Uint8Array } {
  return {
    fileName: `${code}.zip`,
    bytes: emptyEntriesZip(projectFolderZipEntries(code), at),
  };
}
