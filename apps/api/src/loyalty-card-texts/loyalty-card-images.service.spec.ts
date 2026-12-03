import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BadRequestException } from "@nestjs/common";
import sharp from "sharp";

import {
  appleStripSizes,
  LoyaltyCardImagesService,
  prepareLoyaltyCardImage,
  type LoyaltyCardImageStore,
} from "./loyalty-card-images.service.js";

/*
  A TÖRZSKÁRTYA WALLET-KÉPEI (55864e4c; acrobot 65186). MI PIROSÍT: ha a kép nem a hely méretére kerül (Apple sáv 1125 x 369, Google
  főkép 1032 x 812), vagy nem középre vágódik; ha a tartalom hamis kiterjesztéssel, SVG-ként, GIF-ként vagy hatalmas vászonnal átmegy;
  ha a feltöltött kép metaadata (GPS) a nyilvános képben marad; ha egy ismeretlen helyre ír; ha egy tár-hiba leállítja a kártyát a kép
  helyett; ha a törlés nem hagy "nincs kép" állapotot; ha az Apple sáv nem három sűrűségben készül.
*/
const solid = (
  width: number,
  height: number,
  format: "png" | "jpeg" | "webp",
) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: 30, b: 30 },
    },
  })
    [format]()
    .toBuffer();

/** A picture whose left half is red and right half blue: the centred cut shows the middle, so both colours stay. */
const halves = async (width: number, height: number) => {
  const left = await sharp({
    create: { width: width / 2, height, channels: 3, background: "#ff0000" },
  })
    .png()
    .toBuffer();
  return sharp({
    create: { width, height, channels: 3, background: "#0000ff" },
  })
    .composite([{ input: left, left: 0, top: 0 }])
    .png()
    .toBuffer();
};

function store() {
  const rows = new Map<string, { sha256: string; content: Uint8Array }>();
  const calls: string[] = [];
  const impl: LoyaltyCardImageStore = {
    all: async () =>
      [...rows].map(([slot, r]) => ({
        slot,
        sha256: r.sha256,
        updatedAt: new Date("2026-12-02T20:00:00Z"),
      })),
    get: async (slot) => {
      const r = rows.get(slot);
      return r
        ? {
            slot,
            sha256: r.sha256,
            updatedAt: new Date("2026-12-02T20:00:00Z"),
            contentType: "image/png",
            width: 1,
            height: 1,
            content: r.content,
          }
        : null;
    },
    put: async (row, userId) => {
      calls.push(`put:${row.slot}:${userId}`);
      rows.set(row.slot, { sha256: row.sha256, content: row.content });
    },
    remove: async (slot, userId) => {
      calls.push(`remove:${slot}:${userId}`);
      rows.delete(slot);
    },
  };
  return { rows, calls, impl };
}

describe("prepareLoyaltyCardImage", () => {
  it("every accepted format becomes a PNG of exactly the place's size, from a source of any size or ratio", async () => {
    for (const format of ["png", "jpeg", "webp"] as const) {
      const strip = await prepareLoyaltyCardImage(
        "apple-strip",
        await solid(1600, 900, format),
      );
      const meta = await sharp(Buffer.from(strip.content)).metadata();
      assert.deepEqual(
        [meta.format, meta.width, meta.height],
        ["png", 1125, 369],
      );
      assert.deepEqual([strip.width, strip.height], [1125, 369]);
      assert.equal(strip.contentType, "image/png");
      assert.match(strip.sha256, /^[0-9a-f]{64}$/);
      const hero = await prepareLoyaltyCardImage(
        "google-hero",
        await solid(300, 1200, format),
      );
      const heroMeta = await sharp(Buffer.from(hero.content)).metadata();
      assert.deepEqual([heroMeta.width, heroMeta.height], [1032, 812]);
    }
  });

  it("the cut is centred: a wide picture with black margins loses them (the sides are cut), and the middle stays", async () => {
    // 2000 x 400 is wider than the strip's ratio: scaled to the height, about 19% goes from each side; the 15% margins are inside that
    const margin = await sharp({
      create: { width: 300, height: 400, channels: 3, background: "#000000" },
    })
      .png()
      .toBuffer();
    const wide = await sharp({
      create: { width: 2000, height: 400, channels: 3, background: "#ffffff" },
    })
      .composite([
        { input: margin, left: 0, top: 0 },
        { input: margin, left: 1700, top: 0 },
      ])
      .png()
      .toBuffer();
    const strip = await prepareLoyaltyCardImage("apple-strip", wide);
    const { data, info } = await sharp(Buffer.from(strip.content))
      .raw()
      .toBuffer({ resolveWithObject: true });
    const px = (x: number) => {
      const i = (Math.floor(info.height / 2) * info.width + x) * info.channels;
      return [data[i], data[i + 1], data[i + 2]];
    };
    assert.deepEqual(px(3), [255, 255, 255], "the left margin was cut off");
    assert.deepEqual(
      px(info.width - 4),
      [255, 255, 255],
      "the right margin was cut off",
    );
    assert.deepEqual(px(Math.floor(info.width / 2)), [255, 255, 255]);
  });

  it("the same picture gives the same hash; a different one a different hash", async () => {
    const a = await prepareLoyaltyCardImage(
      "google-hero",
      await solid(800, 600, "png"),
    );
    const b = await prepareLoyaltyCardImage(
      "google-hero",
      await solid(800, 600, "png"),
    );
    const c = await prepareLoyaltyCardImage(
      "google-hero",
      await halves(800, 600),
    );
    assert.equal(a.sha256, b.sha256);
    assert.notEqual(a.sha256, c.sha256);
  });

  it("the metadata (a GPS tag in a phone photo, a PNG's eXIf, a WebP's EXIF block) does not survive in the stored picture", async () => {
    for (const format of ["jpeg", "png", "webp"] as const) {
      const tagged = await sharp({
        create: { width: 640, height: 480, channels: 3, background: "#123456" },
      })
        .withExif({
          IFD3: { GPSLatitudeRef: "N", GPSLatitude: "47/1 30/1 0/1" },
        })
        [format]()
        .toBuffer();
      assert.ok(
        (await sharp(tagged).metadata()).exif,
        `the test ${format} carries EXIF`,
      );
      const out = await prepareLoyaltyCardImage("google-hero", tagged);
      assert.equal(
        (await sharp(Buffer.from(out.content)).metadata()).exif,
        undefined,
        format,
      );
    }
  });

  it("refuses an SVG, a GIF, a non-image, an empty file and a huge canvas, in words for the user", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>1</script></svg>',
    );
    const gif = await sharp({
      create: { width: 10, height: 10, channels: 3, background: "#fff" },
    })
      .gif()
      .toBuffer();
    const huge = await sharp({
      create: { width: 6100, height: 10, channels: 3, background: "#fff" },
    })
      .png()
      .toBuffer();
    for (const bad of [
      svg,
      gif,
      Buffer.from("not an image"),
      Buffer.alloc(0),
      huge,
    ])
      await assert.rejects(
        prepareLoyaltyCardImage("apple-strip", new Uint8Array(bad)),
        BadRequestException,
      );
  });
});

describe("appleStripSizes", () => {
  it("makes the three densities of the strip: 375 x 123, 750 x 246, 1125 x 369", async () => {
    const stored = (
      await prepareLoyaltyCardImage(
        "apple-strip",
        await solid(1200, 400, "png"),
      )
    ).content;
    const sizes = await appleStripSizes(stored);
    const dims = async (b: Buffer) => {
      const m = await sharp(b).metadata();
      return [m.width, m.height];
    };
    assert.deepEqual(await dims(sizes.x1), [375, 123]);
    assert.deepEqual(await dims(sizes.x2), [750, 246]);
    assert.deepEqual(await dims(sizes.x3), [1125, 369]);
  });
});

describe("LoyaltyCardImagesService", () => {
  it("lists every place; no row means no image, and an upload and a removal move exactly its place", async () => {
    const s = store();
    const svc = new LoyaltyCardImagesService(s.impl);
    assert.deepEqual(
      (await svc.list()).map((i) => [i.slot, i.present, i.sha256]),
      [
        ["apple-strip", false, null],
        ["google-hero", false, null],
      ],
    );
    const info = await svc.upload(
      "google-hero",
      await solid(900, 700, "png"),
      "u1",
    );
    assert.equal(info.present, true);
    assert.match(info.sha256!, /^[0-9a-f]{64}$/);
    assert.deepEqual(
      (await svc.list()).map((i) => i.present),
      [false, true],
    );
    assert.equal((await svc.content("google-hero"))?.sha256, info.sha256);
    assert.equal(await svc.content("apple-strip"), null);
    const removed = await svc.remove("google-hero", "u1");
    assert.deepEqual([removed.present, removed.sha256], [false, null]);
    assert.deepEqual(s.calls, ["put:google-hero:u1", "remove:google-hero:u1"]);
  });

  it("an unknown place has no content, and a bad upload writes nothing", async () => {
    const s = store();
    const svc = new LoyaltyCardImagesService(s.impl);
    assert.equal(await svc.content("nincs-ilyen"), null);
    await assert.rejects(
      svc.upload("apple-strip", Buffer.from("nope"), "u1"),
      BadRequestException,
    );
    assert.deepEqual(s.calls, []);
  });

  it("a store failure on a read means no picture, not a stopped card", async () => {
    const svc = new LoyaltyCardImagesService({
      all: async () => [
        { slot: "google-hero", sha256: "ab".repeat(32), updatedAt: new Date() },
        { slot: "apple-strip", sha256: "cd".repeat(32), updatedAt: new Date() },
      ],
      get: async () => {
        throw new Error("db down");
      },
      put: async () => undefined,
      remove: async () => undefined,
    });
    assert.equal(await svc.content("google-hero"), null);
    assert.equal(await svc.appleStrip(), null);
    const blind = new LoyaltyCardImagesService({
      all: async () => {
        throw new Error("db down");
      },
      get: async () => null,
      put: async () => undefined,
      remove: async () => undefined,
    });
    assert.equal(await blind.digest("google-hero"), null);
    assert.equal(await blind.content("google-hero"), null);
  });

  it("the bytes are read once per picture: again only when the digest changes, and a removed picture is gone (barracuda, 2026-12-03, point 3)", async () => {
    const s = store();
    let gets = 0;
    const svc = new LoyaltyCardImagesService({
      ...s.impl,
      get: async (slot) => {
        gets += 1;
        return s.impl.get(slot);
      },
    });
    const first = await svc.upload(
      "google-hero",
      await solid(900, 700, "png"),
      "u1",
    );
    assert.equal(await svc.digest("google-hero"), first.sha256);
    assert.equal(gets, 0, "the digest reads no bytes");
    assert.equal((await svc.content("google-hero"))?.sha256, first.sha256);
    assert.equal((await svc.content("google-hero"))?.sha256, first.sha256);
    assert.equal(gets, 1, "the second serve is the kept picture");
    const second = await svc.upload(
      "google-hero",
      await halves(900, 700),
      "u1",
    );
    assert.notEqual(second.sha256, first.sha256);
    const served = await svc.content("google-hero");
    assert.equal(served?.sha256, second.sha256);
    assert.deepEqual(
      served?.bytes,
      s.rows.get("google-hero")!.content,
      "the replaced picture's bytes, not the kept ones",
    );
    assert.equal(gets, 2);
    await svc.remove("google-hero", "u1");
    assert.equal(await svc.content("google-hero"), null);
    assert.equal(await svc.digest("google-hero"), null);
  });

  it("the Apple strip comes in three densities when there is a picture", async () => {
    const s = store();
    const svc = new LoyaltyCardImagesService(s.impl);
    assert.equal(await svc.appleStrip(), null);
    await svc.upload("apple-strip", await solid(1500, 500, "jpeg"), "u1");
    const strip = await svc.appleStrip();
    assert.ok(
      strip && strip.x1.length > 0 && strip.x3.length > strip.x1.length,
    );
  });
});
