import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { MedusaAdminClient } from "./medusa-admin.client.js";
import {
  brandIsShown,
  brandRecord,
  brandRecordDiffers,
  type MedusaBrandRecord,
  type OsBrandForShop,
} from "./medusa-brand-module.policy.js";
import {
  describeBrandLink,
  MedusaBrandModuleService,
} from "./medusa-brand-module.service.js";

const marka = (over: Partial<OsBrandForShop> = {}): OsBrandForShop => ({
  id: "brand-1",
  name: "Aquaforest",
  slug: "aquaforest",
  description: "Leírás.",
  intro: "Bevezető.",
  seoTitle: null,
  metaDescription: "  ",
  logoUrl: null,
  websiteUrl: null,
  accentColor: null,
  heroImageUrl: null,
  heroImageMobileUrl: null,
  tagline: null,
  facts: null,
  gallery: null,
  categoryImages: null,
  showTileSection: true,
  isActive: true,
  archivedAt: null,
  ...over,
});

/**
 * A bolt duplaja: a marka-rekordokat es a termek-kapcsolatokat tarolja, es
 * minden hivast felir. Csak a negy marka-metodus el; mas hivas hibat dob.
 */
function bolt(
  kezdo: {
    brands?: Record<string, MedusaBrandRecord>;
    links?: Record<string, string | null>;
  } = {},
) {
  const brands = { ...(kezdo.brands ?? {}) };
  const links = { ...(kezdo.links ?? {}) };
  const hivasok: string[] = [];
  const client = {
    fetchBrand: async (id: string) => {
      hivasok.push(`GET brand ${id}`);
      return brands[id] ?? null;
    },
    setBrand: async (id: string, record: MedusaBrandRecord) => {
      hivasok.push(`PUT brand ${id}`);
      brands[id] = record;
      return record;
    },
    fetchProductBrand: async (productId: string) => {
      hivasok.push(`GET link ${productId}`);
      return links[productId] ?? null;
    },
    setProductBrand: async (productId: string, osBrandId: string | null) => {
      hivasok.push(`PUT link ${productId}=${osBrandId}`);
      links[productId] = osBrandId;
    },
  } as unknown as MedusaAdminClient;
  return { client, hivasok, brands, links };
}

describe("brandRecord", () => {
  it("a slug a handle, es az ures szoveg null", () => {
    assert.deepEqual(brandRecord(marka()), {
      name: "Aquaforest",
      handle: "aquaforest",
      description: "Leírás.",
      intro: "Bevezető.",
      seo_title: null,
      meta_description: null,
      logo_url: null,
      website_url: null,
      accent_color: null,
      hero_image_url: null,
      hero_image_mobile_url: null,
      tagline: null,
      facts: [],
      gallery: [],
      category_images: {},
      show_tile_section: true,
    });
  });

  it("a sablon mezoi kimennek: a szin, a ket hero, a mondat, a tenyek, a galeria, a kategoria-kepek, a kapcsolo", () => {
    const rekord = brandRecord(
      marka({
        accentColor: "#6b2f8f",
        heroImageUrl: " https://x.y/static/h.jpg ",
        heroImageMobileUrl: "https://x.y/static/m.jpg",
        tagline: "Egy mondat.",
        facts: [{ value: "1995", label: "alapítva" }],
        gallery: [{ url: "https://x.y/static/g.jpg", alt: "Üzem" }],
        categoryImages: { so: "https://x.y/static/so.jpg" },
        showTileSection: false,
      }),
    );
    assert.equal(rekord.accent_color, "#6b2f8f");
    assert.equal(rekord.hero_image_url, "https://x.y/static/h.jpg");
    assert.equal(rekord.hero_image_mobile_url, "https://x.y/static/m.jpg");
    assert.equal(rekord.tagline, "Egy mondat.");
    assert.deepEqual(rekord.facts, [{ value: "1995", label: "alapítva" }]);
    assert.deepEqual(rekord.gallery, [
      { url: "https://x.y/static/g.jpg", alt: "Üzem" },
    ]);
    assert.deepEqual(rekord.category_images, {
      so: "https://x.y/static/so.jpg",
    });
    assert.equal(rekord.show_tile_section, false);
  });

  it("a JSON oszlopokat vedekezve olvassa: a rossz alak es a hianyos sor kimarad, a negyedik teny utan a tobbi is, a harmadik kep utan a tobbi is", () => {
    const rekord = brandRecord(
      marka({
        facts: [
          { value: "1", label: "a" },
          { value: "2" },
          "szoveg",
          { value: "  ", label: "b" },
          { value: "3", label: "c" },
          { value: "4", label: "d" },
          { value: "5", label: "e" },
          { value: "6", label: "f" },
        ],
        gallery: [
          { url: "https://x.y/1", alt: "a" },
          { url: "https://x.y/2", alt: "" },
          { url: "https://x.y/3", alt: "c" },
          { url: "https://x.y/4", alt: "d" },
          { url: "https://x.y/5", alt: "e" },
        ],
        categoryImages: { a: "https://x.y/a", b: 5, " ": "https://x.y/z" },
      }),
    );
    assert.deepEqual(
      rekord.facts.map((f) => f.value),
      ["1", "3", "4", "5"],
    );
    assert.deepEqual(
      rekord.gallery.map((g) => g.url),
      ["https://x.y/1", "https://x.y/3", "https://x.y/4"],
    );
    assert.deepEqual(rekord.category_images, { a: "https://x.y/a" });
    assert.deepEqual(
      brandRecord(
        marka({ facts: "nem tomb", gallery: 7, categoryImages: ["x"] }),
      ).facts,
      [],
    );
  });

  it("a sablon nelkuli marka NEM kulonbseg egy olyan bolti rekorddal szemben, amelyik ures listat es kapcsolot visszaad vagy a kulcsokat sem ismeri; a sablonos marka viszont az", () => {
    const sablonNelkul = brandRecord(marka());
    const regiBolt = {
      name: "Aquaforest",
      handle: "aquaforest",
      description: "Leírás.",
      intro: "Bevezető.",
      seo_title: null,
      meta_description: null,
      logo_url: null,
      website_url: null,
    } as Partial<MedusaBrandRecord>;
    assert.equal(brandRecordDiffers(regiBolt, sablonNelkul), false);
    assert.equal(
      brandRecordDiffers({ ...sablonNelkul, facts: [] }, sablonNelkul),
      false,
    );
    const sablonos = brandRecord(
      marka({ tagline: "Mondat.", facts: [{ value: "1", label: "a" }] }),
    );
    assert.equal(brandRecordDiffers(regiBolt, sablonos), true);
    assert.equal(
      brandRecordDiffers({ ...sablonos, tagline: "Más." }, sablonos),
      true,
    );
    assert.equal(
      brandRecordDiffers(
        { ...sablonos, facts: [{ value: "2", label: "a" }] },
        sablonos,
      ),
      true,
    );
    assert.equal(
      brandRecordDiffers(
        { ...sablonNelkul, show_tile_section: false },
        sablonNelkul,
      ),
      true,
    );
    // the key order inside a fact or a gallery row is not a difference (the shop's JSON storage may return {label, value} and {alt, url})
    const forditott = brandRecord(
      marka({
        facts: [{ value: "1", label: "a" }],
        gallery: [{ url: "https://x.y/g", alt: "Üzem" }],
      }),
    );
    assert.equal(
      brandRecordDiffers(
        {
          ...forditott,
          facts: [{ label: "a", value: "1" }],
          gallery: [{ alt: "Üzem", url: "https://x.y/g" }],
        } as Partial<MedusaBrandRecord>,
        forditott,
      ),
      false,
    );
    assert.equal(
      brandRecordDiffers(
        {
          ...forditott,
          facts: [{ label: "b", value: "1" }],
        } as Partial<MedusaBrandRecord>,
        forditott,
      ),
      true,
    );
    // the order of the category map keys is not a difference
    const ket = brandRecord(
      marka({ categoryImages: { a: "https://x.y/a", b: "https://x.y/b" } }),
    );
    assert.equal(
      brandRecordDiffers(
        { ...ket, category_images: { b: "https://x.y/b", a: "https://x.y/a" } },
        ket,
      ),
      false,
    );
    assert.equal(
      brandRecordDiffers(
        { ...ket, category_images: { a: "https://x.y/a" } },
        ket,
      ),
      true,
    );
  });

  it("a kikapcsolt vagy archivalt marka nem kap boltoldalt", () => {
    assert.equal(brandIsShown(marka()), true);
    assert.equal(brandIsShown(marka({ isActive: false })), false);
    assert.equal(brandIsShown(marka({ archivedAt: new Date() })), false);
    assert.equal(brandIsShown(null), false);
  });

  it("egy hianyzo vagy eltero mezo kulonbseg, az azonos rekord nem", () => {
    const wanted = brandRecord(marka());
    assert.equal(brandRecordDiffers(null, wanted), true);
    assert.equal(brandRecordDiffers({ ...wanted }, wanted), false);
    assert.equal(
      brandRecordDiffers({ ...wanted, seo_title: "Más" }, wanted),
      true,
    );
    const { intro: _, ...hianyos } = wanted;
    assert.equal(brandRecordDiffers(hianyos, wanted), true);
  });
});

/** Ezekben a termék nem írhat márka-rekordot: ha mégis kérné, az hiba. */
const sajat = async () => assert.fail("a márka-rekord nem változott");

describe("MedusaBrandModuleService", () => {
  it("elso termeknel a rekordot es a kapcsolatot is kiirja, a masodiknal a rekordot mar nem nezi", async () => {
    const { client, hivasok, links } = bolt();
    const service = new MedusaBrandModuleService(client, async (id) => {
      await client.setBrand(id, brandRecord(marka()));
      return "applied";
    });

    const elso = await service.project("prod_a", marka());
    const masodik = await service.project("prod_b", marka());

    assert.deepEqual(hivasok, [
      "GET brand brand-1",
      "PUT brand brand-1",
      "GET link prod_a",
      "PUT link prod_a=brand-1",
      "GET link prod_b",
      "PUT link prod_b=brand-1",
    ]);
    assert.deepEqual(
      [elso.brandRecord, masodik.brandRecord],
      ["applied", "cached"],
    );
    assert.deepEqual(links, { prod_a: "brand-1", prod_b: "brand-1" });
  });

  it("eltero rekordnal sosem a termekkel olvasott marka megy ki: a kiiras a sajat, friss olvasasae", async () => {
    const { client, hivasok } = bolt({
      brands: { "brand-1": brandRecord(marka({ intro: "az uj szoveg" })) },
      links: { prod_a: "brand-1" },
    });
    const kert: string[] = [];
    const kimenet = await new MedusaBrandModuleService(client, async (id) => {
      kert.push(id);
      return "unchanged";
    }).project("prod_a", marka({ intro: "a regi szoveg" }));
    assert.deepEqual(kert, ["brand-1"]);
    assert.deepEqual(hivasok, ["GET brand brand-1", "GET link prod_a"]);
    assert.equal(kimenet.brandRecord, "unchanged");
  });

  it("ami mar igy allt, ahhoz nem ir", async () => {
    const { client, hivasok } = bolt({
      brands: { "brand-1": brandRecord(marka()) },
      links: { prod_a: "brand-1" },
    });
    const kimenet = await new MedusaBrandModuleService(client, sajat).project(
      "prod_a",
      marka(),
    );
    assert.deepEqual(hivasok, ["GET brand brand-1", "GET link prod_a"]);
    assert.deepEqual(kimenet, {
      action: "unchanged",
      osBrandId: "brand-1",
      brandRecord: "unchanged",
    });
  });

  it("marka nelkul, vagy archivalt markaval a kapcsolat torlodik, a rekordhoz nem nyul", async () => {
    const { client, hivasok, links } = bolt({
      links: { prod_a: "brand-1", prod_b: "brand-1" },
    });
    const service = new MedusaBrandModuleService(client, sajat);
    await service.project("prod_a", null);
    await service.project("prod_b", marka({ isActive: false }));
    assert.deepEqual(hivasok, [
      "GET link prod_a",
      "PUT link prod_a=null",
      "GET link prod_b",
      "PUT link prod_b=null",
    ]);
    assert.deepEqual(links, { prod_a: null, prod_b: null });
  });

  it("a marka nelkuli, valtozatlan termek egyetlen irast sem kuld", async () => {
    const { client, hivasok } = bolt();
    const kimenet = await new MedusaBrandModuleService(client, sajat).project(
      "prod_a",
      null,
    );
    assert.deepEqual(hivasok, ["GET link prod_a"]);
    assert.equal(kimenet.action, "unchanged");
  });

  it("a kimeneti sor megmondja, mi tortent", () => {
    assert.equal(
      describeBrandLink({
        action: "applied",
        osBrandId: "brand-1",
        brandRecord: "applied",
      }),
      "      márka-kapcsolat: most állítottuk be (márka brand-1, a márka adatai most kerültek ki)\n",
    );
    assert.equal(
      describeBrandLink({
        action: "applied",
        osBrandId: null,
        brandRecord: "none",
      }),
      "      márka-kapcsolat: most állítottuk be (márka nélkül)\n",
    );
  });
});
