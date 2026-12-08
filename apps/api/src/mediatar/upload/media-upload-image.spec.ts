import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { crc32 } from "node:zlib";

import {
  MediaUploadRejected,
  prepareUploadImage,
  uploadKindOf,
} from "./media-upload-image.js";

/**
 * THE CHECK AND THE CLEANING, ON REAL FILES (card 56d7a410, barracuda 68789). The JPEG, PNG and WebP fixtures are written by sharp with
 * the camera's kind of metadata in them (a GPS position, an author, a body serial number, an XMP packet with the position again); the
 * HEIC one is put together box by box, its EXIF item carrying the same TIFF block. Every assertion about the result reads the bytes with
 * the spec's OWN small TIFF reader, not with the code under test.
 */
const ARTIST = "Kovacs Bela";
const SERIAL = "SN998877";
const XMP_GPS = 'exif:GPSLatitude="47,29.0N"';
const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" ${XMP_GPS}/></rdf:RDF></x:xmpmeta>`;
const EXIF = {
  IFD0: { Artist: ARTIST, Make: "Canon", Model: "EOS R6" },
  IFD2: { BodySerialNumber: SERIAL, DateTimeOriginal: "2026:12:08 10:00:00" },
  IFD3: {
    GPSLatitudeRef: "N",
    GPSLatitude: "47/1 29/1 0/1",
    GPSLongitudeRef: "E",
    GPSLongitude: "19/1 2/1 0/1",
  },
};

async function sharpOf() {
  return (await import("sharp")).default;
}

async function fixture(
  format: "jpeg" | "png" | "webp",
  width = 64,
  height = 48,
): Promise<Uint8Array> {
  const sharp = await sharpOf();
  const image = sharp({
    create: { width, height, channels: 3, background: "#335577" },
  })
    [format]()
    .withMetadata({ orientation: 6 })
    .withExifMerge(EXIF);
  return new Uint8Array(
    await (format === "png" ? image : image.withXmp(XMP)).toBuffer(),
  );
}

const has = (bytes: Uint8Array, text: string) =>
  Buffer.from(bytes).includes(text);

/** The spec's own TIFF reader: the tags of IFD0, of the EXIF directory and of the GPS directory. */
function tiffTags(bytes: Uint8Array, start: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset + start);
  const little = view.getUint16(0) === 0x4949;
  const u16 = (o: number) => view.getUint16(o, little);
  const u32 = (o: number) => view.getUint32(o, little);
  const read = (offset: number) => {
    const tags = new Map<number, number>();
    for (let i = 0; i < u16(offset); i++) {
      const entry = offset + 2 + 12 * i;
      tags.set(u16(entry), entry);
    }
    return tags;
  };
  const ifd0 = read(u32(4));
  const exifEntry = ifd0.get(0x8769);
  const exif =
    exifEntry === undefined
      ? new Map<number, number>()
      : read(u32(exifEntry + 8));
  const orientationEntry = ifd0.get(0x0112);
  return {
    ifd0: [...ifd0.keys()],
    exif: [...exif.keys()],
    orientation:
      orientationEntry === undefined ? null : u16(orientationEntry + 8),
  };
}

const exifStartInJpeg = (bytes: Uint8Array) =>
  Buffer.from(bytes).indexOf("Exif\0\0") + 6;

describe("prepareUploadImage: JPEG", () => {
  it("takes out the position, the author, the serial number and the XMP, keeps the orientation and every pixel", async () => {
    const sharp = await sharpOf();
    const bytes = await fixture("jpeg");
    const before = await sharp(Buffer.from(bytes)).raw().toBuffer();
    assert.ok(
      has(bytes, ARTIST) && has(bytes, SERIAL) && has(bytes, XMP_GPS),
      "the fixture carries them",
    );
    assert.ok(
      tiffTags(bytes, exifStartInJpeg(bytes)).ifd0.includes(0x8825),
      "the fixture has a GPS directory",
    );

    const prepared = prepareUploadImage(bytes);

    assert.equal(prepared.kind, "jpeg");
    assert.deepEqual([prepared.width, prepared.height], [64, 48]);
    for (const name of ["GPS", "Artist", "BodySerialNumber", "XMP"])
      assert.ok(prepared.removed.includes(name), `${name} reported`);
    assert.equal(has(bytes, ARTIST), false);
    assert.equal(has(bytes, SERIAL), false);
    assert.equal(has(bytes, XMP_GPS), false);
    const tags = tiffTags(bytes, exifStartInJpeg(bytes));
    assert.equal(tags.ifd0.includes(0x8825), false, "no GPS directory");
    assert.equal(tags.ifd0.includes(0x013b), false, "no Artist");
    assert.equal(tags.exif.includes(0xa431), false, "no BodySerialNumber");
    assert.ok(tags.ifd0.includes(0x010f), "the make stays");
    assert.ok(tags.exif.includes(0x9003), "the date taken stays");
    assert.equal(tags.orientation, 6, "the orientation stays");
    const meta = await sharp(Buffer.from(bytes)).metadata();
    assert.equal(meta.orientation, 6);
    assert.ok(
      (await sharp(Buffer.from(bytes)).raw().toBuffer()).equals(before),
      "not re-encoded: the same pixels",
    );
  });

  it("cleans a picture appended after the first one too (the previews phones and cameras add)", async () => {
    const first = await fixture("jpeg");
    const second = await fixture("jpeg", 16, 12);
    const bytes = new Uint8Array([...first, ...second]);
    const prepared = prepareUploadImage(bytes);
    assert.deepEqual(
      [prepared.width, prepared.height],
      [64, 48],
      "the size is the first picture's",
    );
    assert.equal(has(bytes, ARTIST), false);
    assert.equal(has(bytes, SERIAL), false);
    assert.equal(has(bytes, XMP_GPS), false);
  });

  it("a GPS directory that points outside the EXIF block refuses the file, never sends it half-cleaned", async () => {
    const bytes = await fixture("jpeg");
    const start = exifStartInJpeg(bytes);
    const view = new DataView(bytes.buffer, bytes.byteOffset + start);
    const little = view.getUint16(0) === 0x4949;
    const ifd0 = view.getUint32(4, little);
    for (let i = 0; i < view.getUint16(ifd0, little); i++) {
      const entry = ifd0 + 2 + 12 * i;
      if (view.getUint16(entry, little) === 0x8825)
        view.setUint32(entry + 8, 0x00ffff00, little);
    }
    assert.throws(
      () => prepareUploadImage(bytes),
      (error) =>
        error instanceof MediaUploadRejected &&
        error.code === "unreadable_metadata",
    );
  });
});

describe("prepareUploadImage: free text (barracuda 68813)", () => {
  it("takes out ImageDescription, UserComment and a JPEG comment segment", async () => {
    const sharp = await sharpOf();
    const written = await sharp({
      create: { width: 16, height: 12, channels: 3, background: "#000" },
    })
      .jpeg()
      .withExifMerge({
        IFD0: { ImageDescription: "Kovacs a Balatonnal" },
        IFD2: { UserComment: "irta Kovacs" },
      })
      .toBuffer();
    // a comment segment right after SOI, as an editor writes one
    const comment = Buffer.from("Szerkesztette: Kovacs");
    const segment = Buffer.concat([
      Buffer.from([0xff, 0xfe, 0, comment.length + 2]),
      comment,
    ]);
    const bytes = new Uint8Array(
      Buffer.concat([written.subarray(0, 2), segment, written.subarray(2)]),
    );
    assert.ok(
      has(bytes, "Balatonnal") &&
        has(bytes, "irta Kovacs") &&
        has(bytes, "Szerkesztette"),
      "the fixture carries them",
    );
    const prepared = prepareUploadImage(bytes);
    for (const name of ["ImageDescription", "UserComment", "Comment"])
      assert.ok(prepared.removed.includes(name), `${name} reported`);
    assert.equal(has(bytes, "Balatonnal"), false);
    assert.equal(has(bytes, "irta Kovacs"), false);
    assert.equal(has(bytes, "Szerkesztette"), false);
    assert.equal(
      (await sharp(Buffer.from(bytes)).metadata()).width,
      16,
      "still a picture",
    );
  });
});

describe("prepareUploadImage: PNG and WebP", () => {
  it("PNG: the eXIf chunk is cleaned and its checksum is right again; the picture still decodes", async () => {
    const sharp = await sharpOf();
    const bytes = await fixture("png");
    assert.ok(has(bytes, ARTIST), "the fixture carries the author");
    const prepared = prepareUploadImage(bytes);
    assert.equal(prepared.kind, "png");
    assert.ok(
      prepared.removed.includes("GPS") && prepared.removed.includes("Artist"),
    );
    assert.equal(has(bytes, ARTIST), false);
    assert.equal(has(bytes, SERIAL), false);
    // every chunk's CRC, recomputed here
    for (let pos = 8; pos < bytes.length;) {
      const length = Buffer.from(bytes).readUInt32BE(pos);
      const crc = Buffer.from(bytes).readUInt32BE(pos + 8 + length);
      assert.equal(
        crc32(bytes.subarray(pos + 4, pos + 8 + length)),
        crc,
        "chunk checksum",
      );
      pos += 12 + length;
    }
    assert.equal((await sharp(Buffer.from(bytes)).metadata()).width, 64);
  });

  it("WebP: the EXIF and the XMP chunk are cleaned; the picture still decodes", async () => {
    const sharp = await sharpOf();
    const bytes = await fixture("webp");
    assert.ok(
      has(bytes, ARTIST) && has(bytes, XMP_GPS),
      "the fixture carries them",
    );
    const prepared = prepareUploadImage(bytes);
    assert.equal(prepared.kind, "webp");
    assert.ok(
      ["GPS", "Artist", "BodySerialNumber", "XMP"].every((n) =>
        prepared.removed.includes(n),
      ),
    );
    assert.equal(has(bytes, ARTIST), false);
    assert.equal(has(bytes, XMP_GPS), false);
    assert.deepEqual([prepared.width, prepared.height], [64, 48]);
    assert.equal((await sharp(Buffer.from(bytes)).metadata()).width, 64);
  });
});

/** A HEIC put together box by box: ftyp, meta (hdlr, iinf with the picture, the EXIF and the XMP item, iloc, iprp with ispe), mdat. */
function heic(
  tiff: Uint8Array,
  options: { method?: number; brand?: string } = {},
): Uint8Array {
  const u32 = (n: number) => [
    (n >>> 24) & 255,
    (n >>> 16) & 255,
    (n >>> 8) & 255,
    n & 255,
  ];
  const u16 = (n: number) => [(n >>> 8) & 255, n & 255];
  const text = (s: string) => [...Buffer.from(s, "latin1")];
  const box = (type: string, ...body: number[][]) => {
    const content = body.flat();
    return [...u32(8 + content.length), ...text(type), ...content];
  };
  const full = (type: string, version: number, ...body: number[][]) =>
    box(type, [version, 0, 0, 0], ...body);
  const exifPayload = [...u32(6), ...text("Exif\0\0"), ...tiff];
  const xmpPayload = text(XMP);
  const ftyp = box(
    "ftyp",
    text(options.brand ?? "heic"),
    u32(0),
    text("mif1"),
    text(options.brand ?? "heic"),
  );
  const infe = (id: number, type: string, extra: number[] = []) =>
    full("infe", 2, u16(id), u16(0), text(type), [0], extra);
  const iinf = full(
    "iinf",
    0,
    u16(3),
    infe(1, "hvc1"),
    infe(2, "Exif"),
    infe(3, "mime", [...text("application/rdf+xml"), 0]),
  );
  const ispe = full("ispe", 0, u32(4000), u32(3000));
  const iprp = box("iprp", box("ipco", ispe));
  const hdlr = full(
    "hdlr",
    0,
    u32(0),
    text("pict"),
    u32(0),
    u32(0),
    u32(0),
    [0],
  );
  // iloc v1: offset 4 bytes, length 4 bytes, base 0, index 0; the offsets are patched in once the layout is known
  const ilocFor = (exifAt: number, xmpAt: number) =>
    full(
      "iloc",
      1,
      [0x44, 0x00],
      u16(2),
      [
        ...u16(2),
        ...u16(options.method ?? 0),
        ...u16(0),
        ...u16(1),
        ...u32(exifAt),
        ...u32(exifPayload.length),
      ],
      [
        ...u16(3),
        ...u16(0),
        ...u16(0),
        ...u16(1),
        ...u32(xmpAt),
        ...u32(xmpPayload.length),
      ],
    );
  const metaWith = (exifAt: number, xmpAt: number) =>
    full("meta", 0, hdlr, iinf, ilocFor(exifAt, xmpAt), iprp);
  const metaLength = metaWith(0, 0).length;
  const mdatStart = ftyp.length + metaLength + 8;
  const meta = metaWith(mdatStart, mdatStart + exifPayload.length);
  return new Uint8Array([
    ...ftyp,
    ...meta,
    ...box("mdat", exifPayload, xmpPayload, [0, 0, 0, 0]),
  ]);
}

async function tiffBlock(): Promise<Uint8Array> {
  const jpeg = await fixture("jpeg");
  const start = exifStartInJpeg(jpeg);
  const segmentLength = Buffer.from(jpeg).readUInt16BE(start - 8);
  return jpeg.slice(start, start - 8 + segmentLength);
}

describe("prepareUploadImage: HEIC", () => {
  it("cleans the EXIF item and blanks the XMP item in place; the size comes from the image extent", async () => {
    const bytes = heic(await tiffBlock());
    assert.equal(uploadKindOf(bytes), "heic");
    assert.ok(
      has(bytes, ARTIST) && has(bytes, SERIAL) && has(bytes, XMP_GPS),
      "the fixture carries them",
    );
    const length = bytes.length;
    const prepared = prepareUploadImage(bytes);
    assert.equal(prepared.kind, "heic");
    assert.deepEqual([prepared.width, prepared.height], [4000, 3000]);
    assert.ok(
      ["GPS", "Artist", "BodySerialNumber", "XMP"].every((n) =>
        prepared.removed.includes(n),
      ),
    );
    assert.equal(bytes.length, length, "nothing moved");
    assert.equal(has(bytes, ARTIST), false);
    assert.equal(has(bytes, SERIAL), false);
    assert.equal(has(bytes, XMP_GPS), false);
    // the payload in mdat, not the item entry, whose type "Exif" is followed by two zero bytes too
    const tags = tiffTags(
      bytes,
      Buffer.from(bytes).lastIndexOf("Exif\0\0") + 6,
    );
    assert.equal(tags.orientation, 6, "the orientation stays");
    assert.equal(tags.ifd0.includes(0x8825), false);
  });

  it("an EXIF item stored by reference (construction method 2) is refused, not guessed at", async () => {
    const bytes = heic(await tiffBlock(), { method: 2 });
    assert.throws(
      () => prepareUploadImage(bytes),
      (error) =>
        error instanceof MediaUploadRejected &&
        error.code === "unreadable_metadata",
    );
  });

  it("an AVIF (the same box format, another codec) is not a HEIC", async () => {
    assert.equal(
      uploadKindOf(heic(await tiffBlock(), { brand: "avif" })),
      null,
    );
  });
});

/** A PNG of a signature, a header chunk and the end chunk only: the size it CLAIMS is what the pixel check reads. */
function pngClaiming(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: number[]) => {
    const body = Buffer.from([...Buffer.from(type, "latin1"), ...data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return [...out];
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk("IHDR", [...ihdr]),
    ...chunk("IEND", []),
  ]);
}

const refusedAs = (code: string) => (error: unknown) =>
  error instanceof MediaUploadRejected && error.code === code;

describe("prepareUploadImage: what is refused", () => {
  it("an SVG (text that can carry script)", () => {
    const svg = new Uint8Array(
      Buffer.from(
        '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      ),
    );
    assert.throws(() => prepareUploadImage(svg), refusedAs("unsupported_type"));
  });

  it("a PDF, whatever its name says (the kind is read from the bytes)", () => {
    const pdf = new Uint8Array(
      Buffer.from("%PDF-1.7\n1 0 obj << >> endobj\n%%EOF"),
    );
    assert.throws(() => prepareUploadImage(pdf), refusedAs("unsupported_type"));
  });

  it("an empty file", () => {
    assert.throws(
      () => prepareUploadImage(new Uint8Array()),
      refusedAs("empty"),
    );
  });

  it("a file over the size limit", async () => {
    const bytes = await fixture("jpeg");
    assert.throws(
      () =>
        prepareUploadImage(bytes, {
          maxBytes: bytes.length - 1,
          maxPixels: 1e9,
        }),
      refusedAs("too_large"),
    );
    assert.doesNotThrow(() =>
      prepareUploadImage(bytes, { maxBytes: bytes.length, maxPixels: 1e9 }),
    );
  });

  it("a header claiming more pixels than the limit, without decoding anything", () => {
    assert.throws(
      () => prepareUploadImage(pngClaiming(20_000, 10_000)),
      refusedAs("too_many_pixels"),
    );
    assert.doesNotThrow(() => prepareUploadImage(pngClaiming(10_000, 10_000)));
  });
});

/*
  A COPY THAT LEAVES THE COMPANY (the download, card 39bb3232): `withoutDevice` takes the device's make and model, the software and the lens out
  too, and nothing else more. The upload keeps them (the tests above: "the make stays"). Every format goes through the same option.
*/
describe("prepareUploadImage: withoutDevice (the download's copy)", () => {
  const withoutDevice = { withoutDevice: true };
  const limits = { maxBytes: 50 * 1024 * 1024, maxPixels: 100_000_000 };

  it("JPEG: the make and the model go with the standing list, the orientation and the date taken stay; the default call keeps the make", async () => {
    const kept = await fixture("jpeg");
    prepareUploadImage(kept);
    assert.ok(
      has(kept, "Canon") && has(kept, "EOS R6"),
      "the upload keeps them",
    );

    const bytes = await fixture("jpeg");
    const prepared = prepareUploadImage(bytes, limits, withoutDevice);
    for (const name of [
      "GPS",
      "Artist",
      "BodySerialNumber",
      "XMP",
      "Make",
      "Model",
    ])
      assert.ok(prepared.removed.includes(name), `${name} reported`);
    assert.equal(has(bytes, "Canon"), false);
    assert.equal(has(bytes, "EOS R6"), false);
    assert.equal(has(bytes, ARTIST), false);
    const tags = tiffTags(bytes, exifStartInJpeg(bytes));
    assert.equal(tags.ifd0.includes(0x010f), false, "no Make");
    assert.equal(tags.ifd0.includes(0x0110), false, "no Model");
    assert.ok(tags.exif.includes(0x9003), "the date taken stays");
    assert.equal(tags.orientation, 6, "the orientation stays");
  });

  it("PNG and WebP: the same, in their own EXIF chunks", async () => {
    for (const format of ["png", "webp"] as const) {
      const bytes = await fixture(format);
      assert.ok(has(bytes, "Canon"), `${format}: the fixture carries the make`);
      const prepared = prepareUploadImage(bytes, limits, withoutDevice);
      assert.ok(prepared.removed.includes("Make"), `${format}: Make reported`);
      assert.equal(has(bytes, "Canon"), false, `${format}: no make`);
      assert.equal(has(bytes, "EOS R6"), false, `${format}: no model`);
      assert.equal(has(bytes, ARTIST), false, `${format}: no artist`);
    }
  });

  it("HEIC: the same, in the EXIF item, and nothing moves", async () => {
    const bytes = heic(await tiffBlock());
    assert.ok(has(bytes, "Canon"));
    const length = bytes.length;
    const prepared = prepareUploadImage(bytes, limits, withoutDevice);
    assert.ok(
      prepared.removed.includes("Make") && prepared.removed.includes("Model"),
    );
    assert.equal(bytes.length, length, "nothing moved");
    assert.equal(has(bytes, "Canon"), false);
    assert.equal(has(bytes, "EOS R6"), false);
    assert.equal(
      tiffTags(bytes, Buffer.from(bytes).lastIndexOf("Exif\0\0") + 6)
        .orientation,
      6,
      "the orientation stays",
    );
  });
});
