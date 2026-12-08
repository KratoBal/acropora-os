/**
 * THE METADATA OF A PICTURE, CLEANED IN PLACE (card 56d7a410, barracuda 68789): the EXIF block every format here carries is a TIFF
 * structure (JPEG's APP1, PNG's eXIf, WebP's EXIF chunk, HEIC's Exif item). What goes, and why:
 *
 *   GPS                  the GPS directory, every entry and its values: where the picture was taken.
 *   Artist, Copyright,   who took it or owns it, as typed into the camera or the phone.
 *   XPAuthor, CameraOwnerName
 *   BodySerialNumber,    the serial numbers: they tie every picture to one camera and one lens.
 *   LensSerialNumber, CameraSerialNumber
 *   MakerNote            the maker's own block; Canon and others keep the serial number and the owner's name in it.
 *   ImageDescription,    free text a person or an app wrote, which can hold a name or a place (barracuda 68813);
 *   UserComment, XPComment, HostComputer (the Mac or PC that edited it), OwnerName (written by some Android phones).
 *
 * Everything else stays, the ORIENTATION above all (tag 0x0112): the picture must not come up sideways in the library. Nothing is
 * re-encoded: the pixels are the camera's.
 *
 * HOW, without moving a byte of the file: a removed entry is taken out of its directory by shifting the entries after it up and
 * lowering the count (the directory's "next" pointer moves with them, the freed tail is zeroed); its value, where it is stored apart
 * from the entry, is zeroed. So no offset elsewhere in the file changes. A directory or a value that points outside the block is not
 * guessed at: `MetadataUnreadable` is thrown, and the caller refuses the file rather than send it uncleaned.
 */
export class MetadataUnreadable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "MetadataUnreadable";
  }
}

const EXIF_IFD = 0x8769;
const GPS_IFD = 0x8825;
const INTEROP_IFD = 0xa005;

/** The tags taken out of any directory, by name for the report. */
export const REMOVED_TIFF_TAGS: ReadonlyMap<number, string> = new Map([
  [0x013b, "Artist"],
  [0x8298, "Copyright"],
  [0x9c9d, "XPAuthor"],
  [0xa430, "CameraOwnerName"],
  [0xa431, "BodySerialNumber"],
  [0xa435, "LensSerialNumber"],
  [0xc62f, "CameraSerialNumber"],
  [0x927c, "MakerNote"],
  [0x010e, "ImageDescription"],
  [0x9286, "UserComment"],
  [0x9c9c, "XPComment"],
  [0x013c, "HostComputer"],
  [0xfde8, "OwnerName"],
]);

/**
 * What a copy that LEAVES the company also loses (the download, card 39bb3232; acrobot's list: "készülék"): the device's make and model, the software
 * that wrote the file and the lens make and model. The upload keeps these (they are no serial number and tie no picture to one camera); a copy handed
 * to a person outside the library does not carry them.
 */
export const DEVICE_TIFF_TAGS: ReadonlyMap<number, string> = new Map([
  [0x010f, "Make"],
  [0x0110, "Model"],
  [0x0131, "Software"],
  [0xa433, "LensMake"],
  [0xa434, "LensModel"],
]);

/** Bytes per value of each TIFF field type. */
const TYPE_SIZE: Readonly<Record<number, number>> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  13: 4,
};

/** How many directories one block may chain or nest: real files have four or five. */
const MAX_DIRECTORIES = 16;

/**
 * Cleans the TIFF block `bytes[start, end)` in place and returns the names of what it took out (each once, in the order met). A block
 * that does not start like TIFF, or points outside itself where it matters, throws `MetadataUnreadable`.
 */
export function scrubTiffMetadata(
  bytes: Uint8Array,
  start: number,
  end: number,
  /** Tags to take out besides `REMOVED_TIFF_TAGS` (the download passes `DEVICE_TIFF_TAGS`). */
  extra?: ReadonlyMap<number, string>,
): string[] {
  if (start < 0 || end > bytes.length || end - start < 8)
    throw new MetadataUnreadable("the EXIF block is too short");
  const view = new DataView(
    bytes.buffer,
    bytes.byteOffset + start,
    end - start,
  );
  const length = end - start;
  const order = view.getUint16(0, false);
  if (order !== 0x4949 && order !== 0x4d4d)
    throw new MetadataUnreadable("the EXIF block has no byte order");
  const little = order === 0x4949;
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  if (u16(2) !== 42) throw new MetadataUnreadable("the EXIF block is not TIFF");

  const removed: string[] = [];
  const note = (name: string) => {
    if (!removed.includes(name)) removed.push(name);
  };
  const visited = new Set<number>();
  const zero = (from: number, to: number) => {
    for (let i = from; i < to; i++) view.setUint8(i, 0);
  };
  const within = (from: number, size: number) =>
    from >= 0 && size >= 0 && from + size <= length;

  /** The bytes of one entry's value, where they are kept apart from the entry: [offset, size], or null when inline. */
  const outOfLine = (entry: number, type: number, count: number) => {
    const per = TYPE_SIZE[type];
    if (per === undefined) return undefined;
    const size = per * count;
    if (size <= 4) return null;
    return [u32(entry + 8), size] as const;
  };

  const directoryAt = (offset: number): number => {
    if (visited.has(offset) || visited.size >= MAX_DIRECTORIES)
      throw new MetadataUnreadable("the EXIF directories loop");
    visited.add(offset);
    if (!within(offset, 2))
      throw new MetadataUnreadable("an EXIF directory is outside the block");
    const count = u16(offset);
    if (!within(offset, 2 + 12 * count + 4))
      throw new MetadataUnreadable("an EXIF directory is outside the block");
    return count;
  };

  /** The GPS directory goes whole: every value it points to, then the directory itself. */
  const dropGps = (offset: number) => {
    const count = directoryAt(offset);
    for (let i = 0; i < count; i++) {
      const entry = offset + 2 + 12 * i;
      const apart = outOfLine(entry, u16(entry + 2), u32(entry + 4));
      if (apart === undefined)
        throw new MetadataUnreadable("a GPS value has an unknown type");
      if (apart) {
        if (!within(apart[0], apart[1]))
          throw new MetadataUnreadable("a GPS value is outside the block");
        zero(apart[0], apart[0] + apart[1]);
      }
    }
    zero(offset, offset + 2 + 12 * count + 4);
  };

  const clean = (offset: number, chain: boolean) => {
    const count = directoryAt(offset);
    const first = offset + 2;
    const next = u32(first + 12 * count);
    const kept: Uint8Array[] = [];
    const children: number[] = [];
    for (let i = 0; i < count; i++) {
      const entry = first + 12 * i;
      const tag = u16(entry);
      if (tag === GPS_IFD) {
        dropGps(u32(entry + 8));
        note("GPS");
        continue;
      }
      const name = REMOVED_TIFF_TAGS.get(tag) ?? extra?.get(tag);
      if (name) {
        const apart = outOfLine(entry, u16(entry + 2), u32(entry + 4));
        if (apart === undefined)
          throw new MetadataUnreadable(`${name} has an unknown type`);
        if (apart) {
          if (!within(apart[0], apart[1]))
            throw new MetadataUnreadable(`${name} is outside the block`);
          zero(apart[0], apart[0] + apart[1]);
        }
        note(name);
        continue;
      }
      if (tag === EXIF_IFD || tag === INTEROP_IFD)
        children.push(u32(entry + 8));
      kept.push(bytes.slice(start + entry, start + entry + 12));
    }
    if (kept.length !== count) {
      // the kept entries close up, the count and the "next" pointer follow them, the freed tail is zeroed
      kept.forEach((entry, i) => bytes.set(entry, start + first + 12 * i));
      view.setUint16(offset, kept.length, little);
      view.setUint32(first + 12 * kept.length, next, little);
      zero(first + 12 * kept.length + 4, first + 12 * count + 4);
    }
    for (const child of children) clean(child, false);
    // IFD0 chains to IFD1 (the thumbnail's directory); the sub-directories do not chain
    if (chain && next !== 0) clean(next, false);
  };

  clean(u32(4), true);
  return removed;
}
