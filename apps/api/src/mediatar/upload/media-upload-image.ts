import { crc32 } from "node:zlib";

import { MEDIA_UPLOAD_LIMITS, type MediaUploadKind } from "@acropora/types";

import {
  DEVICE_TIFF_TAGS,
  MetadataUnreadable,
  scrubTiffMetadata,
} from "./tiff-metadata-scrub.js";

/** The tags a cleaning may take out besides the standing list (see `DEVICE_TIFF_TAGS`). */
type ExtraTags = ReadonlyMap<number, string> | undefined;

/**
 * A PICTURE BOUND FOR THE LIBRARY, CHECKED AND CLEANED BY ITS BYTES (card 56d7a410, barracuda 68789). Before a file leaves for the NAS:
 *
 * - THE KIND COMES FROM THE CONTENT. The browser's type and the file's name are the caller's claim; the first bytes decide. JPEG, PNG,
 *   HEIC/HEIF and WebP pass; everything else (SVG, PDF, a PDF named .jpg, RAW for now) is refused.
 * - THE PIXEL COUNT COMES FROM THE HEADER, never from decoding: a small file can unpack to a huge canvas, and nothing here decodes.
 * - THE METADATA IS CLEANED IN PLACE, losslessly: the GPS, author, owner and serial-number fields go (`tiff-metadata-scrub.ts`), the XMP
 *   and IPTC blocks (which carry the same, in their own words) and the JPEG comment are blanked, the orientation stays. A file whose metadata cannot be read
 *   with certainty is refused, never sent half-cleaned.
 *
 * A NEW KIND IS ONE ROW in `KINDS` (and its name in `MEDIA_UPLOAD_KINDS`): how to recognise it, and how to read its size and clean it.
 */
export type MediaUploadRejection =
  | "empty"
  | "too_large"
  | "unsupported_type"
  | "too_many_pixels"
  | "unreadable_metadata";

export class MediaUploadRejected extends Error {
  constructor(
    readonly code: MediaUploadRejection,
    /** Worded for the user. */
    readonly userMessage: string,
  ) {
    super(code);
    this.name = "MediaUploadRejected";
  }
}

export interface PreparedUpload {
  kind: MediaUploadKind;
  contentType: string;
  extension: string;
  width: number;
  height: number;
  /** The metadata fields taken out (each once). */
  removed: string[];
}

interface KindRow {
  kind: MediaUploadKind;
  name: string;
  contentType: string;
  extension: string;
  matches: (bytes: Uint8Array) => boolean;
  /** Reads the size from the header and cleans the metadata in place. Throws `MetadataUnreadable` on a structure it cannot follow. */
  prepare: (
    bytes: Uint8Array,
    extra?: ExtraTags,
  ) => {
    width: number;
    height: number;
    removed: string[];
  };
}

const ascii = (bytes: Uint8Array, at: number, length: number) =>
  at + length <= bytes.length
    ? String.fromCharCode(...bytes.subarray(at, at + length))
    : "";
const be16 = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;
const be32 = (b: Uint8Array, at: number) =>
  ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;
const le16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const le24 = (b: Uint8Array, at: number) =>
  b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const le32 = (b: Uint8Array, at: number) =>
  (le24(b, at) + b[at + 3]! * 0x1000000) >>> 0;

const merge = (into: string[], more: string[]) => {
  for (const name of more) if (!into.includes(name)) into.push(name);
};
const startsWith = (bytes: Uint8Array, at: number, text: string) =>
  ascii(bytes, at, text.length) === text;

// ---------------------------------------------------------------- JPEG

const JPEG_SOF = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);
const XMP_PREFIXES = [
  "http://ns.adobe.com/xap/1.0/\0",
  "http://ns.adobe.com/xmp/extension/\0",
];

/** One JPEG from its SOI: its segments are cleaned, and the position after its EOI is returned (with the frame size it declared). */
function cleanOneJpeg(
  bytes: Uint8Array,
  start: number,
  removed: string[],
  extra?: ExtraTags,
) {
  if (bytes[start] !== 0xff || bytes[start + 1] !== 0xd8)
    throw new MetadataUnreadable("a JPEG does not start with SOI");
  let pos = start + 2;
  let size: { width: number; height: number } | null = null;
  while (pos + 1 < bytes.length) {
    if (bytes[pos] !== 0xff)
      throw new MetadataUnreadable("a JPEG segment is broken");
    const marker = bytes[pos + 1]!;
    if (marker === 0xff) {
      pos += 1;
      continue;
    }
    if (marker === 0xd9) return { end: pos + 2, size };
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      pos += 2;
      continue;
    }
    if (pos + 4 > bytes.length)
      throw new MetadataUnreadable("a JPEG segment is cut off");
    const segmentEnd = pos + 2 + be16(bytes, pos + 2);
    if (segmentEnd > bytes.length || segmentEnd < pos + 4)
      throw new MetadataUnreadable("a JPEG segment is outside the file");
    const data = pos + 4;
    if (marker === 0xe1 && startsWith(bytes, data, "Exif\0\0")) {
      merge(removed, scrubTiffMetadata(bytes, data + 6, segmentEnd, extra));
    } else if (
      (marker === 0xe1 &&
        XMP_PREFIXES.some((p) => startsWith(bytes, data, p))) ||
      (marker === 0xed && startsWith(bytes, data, "Photoshop 3.0\0"))
    ) {
      // XMP (APP1) and IPTC (APP13) become an empty comment segment of the same length: nothing after them moves
      bytes[pos + 1] = 0xfe;
      bytes.fill(0, data, segmentEnd);
      merge(removed, [marker === 0xed ? "IPTC" : "XMP"]);
    } else if (marker === 0xfe) {
      // a comment segment: free text an editor or a camera may write a name into (barracuda 68813); zeroed, its length kept
      if (bytes.subarray(data, segmentEnd).some((byte) => byte !== 0)) {
        bytes.fill(0, data, segmentEnd);
        merge(removed, ["Comment"]);
      }
    } else if (
      JPEG_SOF.has(marker) &&
      size === null &&
      segmentEnd >= data + 5
    ) {
      size = { height: be16(bytes, data + 1), width: be16(bytes, data + 3) };
    }
    pos = segmentEnd;
    if (marker === 0xda) {
      // the entropy-coded data: up to the next marker that is not a stuffed byte or a restart
      while (pos + 1 < bytes.length) {
        if (bytes[pos] === 0xff) {
          const next = bytes[pos + 1]!;
          if (next !== 0x00 && !(next >= 0xd0 && next <= 0xd7) && next !== 0xff)
            break;
        }
        pos += 1;
      }
    }
  }
  throw new MetadataUnreadable("a JPEG has no end");
}

/** The main picture, then every picture appended after it (the multi-picture previews and gain maps phones and cameras add). */
function prepareJpeg(bytes: Uint8Array, extra?: ExtraTags) {
  const removed: string[] = [];
  const first = cleanOneJpeg(bytes, 0, removed, extra);
  if (!first.size)
    throw new MetadataUnreadable("the JPEG declares no frame size");
  let from = first.end;
  for (;;) {
    let next = -1;
    for (let i = from; i + 2 < bytes.length; i++)
      if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
        next = i;
        break;
      }
    if (next < 0) break;
    from = cleanOneJpeg(bytes, next, removed, extra).end;
  }
  return { ...first.size, removed };
}

// ---------------------------------------------------------------- PNG

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_TEXT = new Set(["tEXt", "zTXt", "iTXt"]);
/** A private, ancillary, safe-to-copy chunk type a reader skips: what a text chunk becomes once blanked. */
const PNG_BLANK_TYPE = "rmXd";

function preparePng(bytes: Uint8Array, extra?: ExtraTags) {
  const removed: string[] = [];
  let pos = 8;
  let size: { width: number; height: number } | null = null;
  while (pos + 12 <= bytes.length) {
    const length = be32(bytes, pos);
    const type = ascii(bytes, pos + 4, 4);
    const data = pos + 8;
    const end = data + length;
    if (end + 4 > bytes.length)
      throw new MetadataUnreadable("a PNG chunk is outside the file");
    let changed = false;
    if (type === "IHDR" && length >= 8)
      size = { width: be32(bytes, data), height: be32(bytes, data + 4) };
    if (type === "eXIf") {
      merge(removed, scrubTiffMetadata(bytes, data, end, extra));
      changed = true;
    } else if (PNG_TEXT.has(type)) {
      const keyword = ascii(bytes, data, Math.min(length, 17));
      merge(removed, [
        keyword.startsWith("XML:com.adobe.xmp") ? "XMP" : "PNG text",
      ]);
      for (let i = 0; i < 4; i++)
        bytes[pos + 4 + i] = PNG_BLANK_TYPE.charCodeAt(i);
      bytes.fill(0, data, end);
      changed = true;
    }
    if (changed) {
      const crc = crc32(bytes.subarray(pos + 4, end));
      bytes[end] = crc >>> 24;
      bytes[end + 1] = (crc >>> 16) & 0xff;
      bytes[end + 2] = (crc >>> 8) & 0xff;
      bytes[end + 3] = crc & 0xff;
    }
    if (type === "IEND") break;
    pos = end + 4;
  }
  if (!size) throw new MetadataUnreadable("the PNG has no header chunk");
  return { ...size, removed };
}

// ---------------------------------------------------------------- WebP

function prepareWebp(bytes: Uint8Array, extra?: ExtraTags) {
  const removed: string[] = [];
  let size: { width: number; height: number } | null = null;
  let vp8x = -1;
  let pos = 12;
  const riffEnd = Math.min(bytes.length, 8 + le32(bytes, 4));
  while (pos + 8 <= riffEnd) {
    const type = ascii(bytes, pos, 4);
    const length = le32(bytes, pos + 4);
    const data = pos + 8;
    const end = data + length;
    if (end > bytes.length)
      throw new MetadataUnreadable("a WebP chunk is outside the file");
    if (type === "VP8X" && length >= 10) {
      vp8x = data;
      size = {
        width: 1 + le24(bytes, data + 4),
        height: 1 + le24(bytes, data + 7),
      };
    } else if (type === "VP8 " && !size && length >= 10) {
      if (
        bytes[data + 3] !== 0x9d ||
        bytes[data + 4] !== 0x01 ||
        bytes[data + 5] !== 0x2a
      )
        throw new MetadataUnreadable("the WebP frame has no start code");
      size = {
        width: le16(bytes, data + 6) & 0x3fff,
        height: le16(bytes, data + 8) & 0x3fff,
      };
    } else if (type === "VP8L" && !size && length >= 5) {
      if (bytes[data] !== 0x2f)
        throw new MetadataUnreadable("the lossless WebP has no signature");
      const bits = le32(bytes, data + 1);
      size = {
        width: 1 + (bits & 0x3fff),
        height: 1 + ((bits >>> 14) & 0x3fff),
      };
    } else if (type === "EXIF") {
      const tiff = startsWith(bytes, data, "Exif\0\0") ? data + 6 : data;
      merge(removed, scrubTiffMetadata(bytes, tiff, end, extra));
    } else if (type === "XMP ") {
      // an unknown chunk a reader skips, its contents zeroed; the header's XMP flag goes too
      bytes.set([0x58, 0x58, 0x58, 0x58], pos);
      bytes.fill(0, data, end);
      merge(removed, ["XMP"]);
    }
    pos = end + (length % 2);
  }
  if (vp8x >= 0 && removed.includes("XMP")) bytes[vp8x] = bytes[vp8x]! & ~0x04;
  if (!size) throw new MetadataUnreadable("the WebP declares no size");
  return { ...size, removed };
}

// ---------------------------------------------------------------- HEIC / HEIF

const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx"]);
const AV1_BRANDS = new Set(["avif", "avis"]);

interface Box {
  type: string;
  start: number;
  /** Where the box's contents begin (after the header). */
  body: number;
  end: number;
}

function boxes(bytes: Uint8Array, from: number, to: number): Box[] {
  const found: Box[] = [];
  let pos = from;
  while (pos + 8 <= to) {
    let size = be32(bytes, pos);
    const type = ascii(bytes, pos + 4, 4);
    let body = pos + 8;
    if (size === 1) {
      if (pos + 16 > to) throw new MetadataUnreadable("a HEIF box is cut off");
      const high = be32(bytes, pos + 8);
      if (high !== 0)
        throw new MetadataUnreadable("a HEIF box is larger than the file");
      size = be32(bytes, pos + 12);
      body = pos + 16;
    } else if (size === 0) size = to - pos;
    if (size < body - pos || pos + size > to)
      throw new MetadataUnreadable(
        `the HEIF box ${type} is outside its parent`,
      );
    found.push({ type, start: pos, body, end: pos + size });
    pos += size;
  }
  return found;
}

function heifBrands(bytes: Uint8Array): string[] {
  if (ascii(bytes, 4, 4) !== "ftyp") return [];
  const size = be32(bytes, 0);
  if (size < 16 || size > bytes.length) return [];
  const brands = [ascii(bytes, 8, 4)];
  for (let at = 16; at + 4 <= size; at += 4) brands.push(ascii(bytes, at, 4));
  return brands;
}

function isHeic(bytes: Uint8Array): boolean {
  const brands = heifBrands(bytes);
  if (brands.some((b) => AV1_BRANDS.has(b))) return false;
  return brands.some((b) => HEIC_BRANDS.has(b) || b === "mif1" || b === "msf1");
}

/** A big-endian number of `size` bytes (0, 4 or 8), as iloc writes its offsets and lengths. */
function sized(bytes: Uint8Array, at: number, size: number): number {
  if (size === 0) return 0;
  if (size === 4) return be32(bytes, at);
  if (size === 8) {
    if (be32(bytes, at) !== 0)
      throw new MetadataUnreadable("a HEIF offset is larger than the file");
    return be32(bytes, at + 4);
  }
  throw new MetadataUnreadable("a HEIF offset has an unknown size");
}

function prepareHeic(bytes: Uint8Array, extra?: ExtraTags) {
  const removed: string[] = [];
  const meta = boxes(bytes, 0, bytes.length).find((b) => b.type === "meta");
  if (!meta) throw new MetadataUnreadable("the HEIF has no meta box");
  const children = boxes(bytes, meta.body + 4, meta.end);
  const child = (type: string) => children.find((b) => b.type === type);

  // iinf: which item is the EXIF block and which the XMP
  const iinf = child("iinf");
  if (!iinf) throw new MetadataUnreadable("the HEIF has no item list");
  const iinfVersion = bytes[iinf.body]!;
  const entriesAt = iinf.body + 4 + (iinfVersion === 0 ? 2 : 4);
  const exifItems = new Set<number>();
  const xmpItems = new Set<number>();
  for (const infe of boxes(bytes, entriesAt, iinf.end)) {
    if (infe.type !== "infe") continue;
    const version = bytes[infe.body]!;
    if (version < 2)
      throw new MetadataUnreadable("a HEIF item entry has an old layout");
    let at = infe.body + 4;
    const id = version === 2 ? be16(bytes, at) : be32(bytes, at);
    at += (version === 2 ? 2 : 4) + 2;
    const itemType = ascii(bytes, at, 4);
    at += 4;
    while (at < infe.end && bytes[at] !== 0) at += 1; // item_name
    at += 1;
    if (itemType === "Exif") exifItems.add(id);
    if (itemType === "mime") {
      const typeEnd = bytes.indexOf(0, at);
      const contentType = ascii(
        bytes,
        at,
        (typeEnd < 0 || typeEnd > infe.end ? infe.end : typeEnd) - at,
      );
      if (contentType === "application/rdf+xml") xmpItems.add(id);
    }
  }

  // iloc: where each of those items' bytes are
  const iloc = child("iloc");
  const idat = child("idat");
  const located = new Map<number, { offset: number; length: number }>();
  if (exifItems.size + xmpItems.size > 0) {
    if (!iloc) throw new MetadataUnreadable("the HEIF has no item locations");
    const version = bytes[iloc.body]!;
    let at = iloc.body + 4;
    const offsetSize = bytes[at]! >> 4;
    const lengthSize = bytes[at]! & 0x0f;
    const baseSize = bytes[at + 1]! >> 4;
    const indexSize =
      version === 1 || version === 2 ? bytes[at + 1]! & 0x0f : 0;
    at += 2;
    const itemCount = version < 2 ? be16(bytes, at) : be32(bytes, at);
    at += version < 2 ? 2 : 4;
    for (let i = 0; i < itemCount; i++) {
      if (at > iloc.end)
        throw new MetadataUnreadable("the HEIF item locations are cut off");
      const id = version < 2 ? be16(bytes, at) : be32(bytes, at);
      at += version < 2 ? 2 : 4;
      let method = 0;
      if (version === 1 || version === 2) {
        method = be16(bytes, at) & 0x0f;
        at += 2;
      }
      at += 2; // data_reference_index
      const base = sized(bytes, at, baseSize);
      at += baseSize;
      const extents = be16(bytes, at);
      at += 2;
      const parts: { offset: number; length: number }[] = [];
      for (let e = 0; e < extents; e++) {
        at += indexSize;
        const offset = sized(bytes, at, offsetSize);
        at += offsetSize;
        const length = sized(bytes, at, lengthSize);
        at += lengthSize;
        parts.push({ offset, length });
      }
      if (!exifItems.has(id) && !xmpItems.has(id)) continue;
      if (parts.length !== 1 || parts[0]!.length === 0)
        throw new MetadataUnreadable(
          "a HEIF metadata item is not in one piece",
        );
      let offset = base + parts[0]!.offset;
      if (method === 1) {
        if (!idat)
          throw new MetadataUnreadable("the HEIF item data box is missing");
        offset += idat.body;
      } else if (method !== 0)
        throw new MetadataUnreadable(
          "a HEIF metadata item is stored by reference",
        );
      const length = parts[0]!.length;
      if (offset + length > bytes.length)
        throw new MetadataUnreadable(
          "a HEIF metadata item is outside the file",
        );
      located.set(id, { offset, length });
    }
  }
  for (const id of exifItems) {
    const place = located.get(id);
    if (!place)
      throw new MetadataUnreadable("the HEIF EXIF item has no location");
    // the item starts with the offset of the TIFF header within it (usually past an "Exif\0\0")
    const tiff = place.offset + 4 + be32(bytes, place.offset);
    merge(
      removed,
      scrubTiffMetadata(bytes, tiff, place.offset + place.length, extra),
    );
  }
  for (const id of xmpItems) {
    const place = located.get(id);
    if (!place)
      throw new MetadataUnreadable("the HEIF XMP item has no location");
    bytes.fill(0x20, place.offset, place.offset + place.length);
    merge(removed, ["XMP"]);
  }

  // the size: the largest image extent declared (a grid's full canvas is the largest)
  let size: { width: number; height: number } | null = null;
  const ipco =
    child("iprp") &&
    boxes(bytes, child("iprp")!.body, child("iprp")!.end).find(
      (b) => b.type === "ipco",
    );
  for (const property of ipco ? boxes(bytes, ipco.body, ipco.end) : []) {
    if (property.type !== "ispe" || property.body + 12 > property.end) continue;
    const width = be32(bytes, property.body + 4);
    const height = be32(bytes, property.body + 8);
    if (!size || width * height > size.width * size.height)
      size = { width, height };
  }
  if (!size) throw new MetadataUnreadable("the HEIF declares no image size");
  return { ...size, removed };
}

// ---------------------------------------------------------------- the kinds

const KINDS: readonly KindRow[] = [
  {
    kind: "jpeg",
    name: "JPEG",
    contentType: "image/jpeg",
    extension: "jpg",
    matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    prepare: prepareJpeg,
  },
  {
    kind: "png",
    name: "PNG",
    contentType: "image/png",
    extension: "png",
    matches: (b) => PNG_SIGNATURE.every((byte, i) => b[i] === byte),
    prepare: preparePng,
  },
  {
    kind: "heic",
    name: "HEIC",
    contentType: "image/heic",
    extension: "heic",
    matches: isHeic,
    prepare: prepareHeic,
  },
  {
    kind: "webp",
    name: "WebP",
    contentType: "image/webp",
    extension: "webp",
    matches: (b) => startsWith(b, 0, "RIFF") && startsWith(b, 8, "WEBP"),
    prepare: prepareWebp,
  },
];

const ALLOWED = `${KINDS.slice(0, -1)
  .map((k) => k.name)
  .join(", ")} vagy ${KINDS.at(-1)!.name}`;

/** The kind of the bytes, or null when none of the allowed kinds. */
export function uploadKindOf(bytes: Uint8Array): MediaUploadKind | null {
  return KINDS.find((row) => row.matches(bytes))?.kind ?? null;
}

/**
 * Checks the picture and cleans its metadata IN PLACE (the caller's buffer is changed). Throws `MediaUploadRejected` with the reason;
 * on a refusal the buffer may be half-cleaned and must not be sent.
 */
export function prepareUploadImage(
  bytes: Uint8Array,
  limits: { maxBytes: number; maxPixels: number } = MEDIA_UPLOAD_LIMITS,
  options: {
    /** Also take out the device's make and model, the software and the lens (a copy that leaves the company: the download). The upload keeps them. */
    withoutDevice?: boolean;
  } = {},
): PreparedUpload {
  const extra: ExtraTags = options.withoutDevice ? DEVICE_TIFF_TAGS : undefined;
  if (bytes.length === 0)
    throw new MediaUploadRejected("empty", "A fájl üres.");
  if (bytes.length > limits.maxBytes)
    throw new MediaUploadRejected(
      "too_large",
      `A kép legfeljebb ${Math.round(limits.maxBytes / 1024 / 1024)} MB lehet.`,
    );
  const row = KINDS.find((k) => k.matches(bytes));
  if (!row)
    throw new MediaUploadRejected(
      "unsupported_type",
      `Ez nem engedett képtípus. Feltölthető: ${ALLOWED}.`,
    );
  let prepared: { width: number; height: number; removed: string[] };
  try {
    prepared = row.prepare(bytes, extra);
  } catch (error) {
    if (error instanceof MetadataUnreadable)
      throw new MediaUploadRejected(
        "unreadable_metadata",
        `A kép adatai (${row.name}) nem olvashatók biztosan, ezért nem töltöm fel: nem tudnám garantálni, hogy a helyadat és a sorozatszám kikerül belőle.`,
      );
    throw error;
  }
  if (prepared.width <= 0 || prepared.height <= 0)
    throw new MediaUploadRejected(
      "unreadable_metadata",
      "A kép mérete nem olvasható.",
    );
  if (prepared.width * prepared.height > limits.maxPixels)
    throw new MediaUploadRejected(
      "too_many_pixels",
      `A kép legfeljebb ${Math.round(limits.maxPixels / 1_000_000)} megapixeles lehet (ez ${prepared.width}×${prepared.height}).`,
    );
  return {
    kind: row.kind,
    contentType: row.contentType,
    extension: row.extension,
    width: prepared.width,
    height: prepared.height,
    removed: prepared.removed,
  };
}
