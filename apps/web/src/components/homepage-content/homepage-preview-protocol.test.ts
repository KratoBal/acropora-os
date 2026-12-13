import { describe, expect, it } from "vitest";

import {
  PREVIEW_MESSAGE,
  previewRecord,
  readPreviewMessage,
} from "./homepage-preview-protocol";

/*
  THE PREVIEW PROTOCOL, OS SIDE. What turns these red: a camel-cased slide or
  footer field (the storefront validator is snake-cased, like the projection);
  null slides sent as an empty list (no hero instead of the default slides); a
  message without the protocol version accepted; a foreign shape read as one
  of ours.
*/
describe("previewRecord", () => {
  it("is the commerce shape, snake_case, null kept as null", () => {
    const record = previewRecord({
      texts: { "mit.cim": "Új" },
      slides: [
        {
          eyebrow: "e",
          title: "t",
          text: "x",
          cta: "c",
          ctaHref: "/store",
          cta2: "",
          cta2Href: null,
          caption: "",
          caption2: "",
          imageUrl: null,
          imageAlt: "a",
        },
      ],
      blocks: [{ key: "hero", visible: false }],
      footer: {
        intro: "<p>x</p>",
        columns: [],
        social: { facebook: null, instagram: null, youtube: null },
        bottomText: "©",
      },
    });
    expect(record.slides?.[0]).toMatchObject({
      cta_href: "/store",
      image_alt: "a",
    });
    expect(record.footer).toEqual({
      intro: "<p>x</p>",
      columns: [],
      social: { facebook: null, instagram: null, youtube: null },
      bottom_text: "©",
    });
    expect(Object.keys(record).sort()).toEqual([
      "blocks",
      "footer",
      "slides",
      "texts",
    ]);
    expect(
      previewRecord({ texts: {}, slides: null, blocks: null, footer: null })
        .slides,
    ).toBeNull();
  });
});

describe("readPreviewMessage", () => {
  it("takes only the versioned messages of the protocol", () => {
    expect(
      readPreviewMessage({ type: PREVIEW_MESSAGE.ready, version: 1 }),
    ).toEqual({
      type: "ready",
    });
    expect(
      readPreviewMessage({
        type: PREVIEW_MESSAGE.selected,
        version: 1,
        block: "markak",
      }),
    ).toEqual({ type: "selected", block: "markak" });
    expect(readPreviewMessage({ type: PREVIEW_MESSAGE.ready })).toBeNull();
    expect(
      readPreviewMessage({ type: PREVIEW_MESSAGE.ready, version: 2 }),
    ).toBeNull();
    expect(readPreviewMessage("ready")).toBeNull();
    expect(
      readPreviewMessage({
        type: PREVIEW_MESSAGE.selected,
        version: 1,
        block: 5,
      }),
    ).toBeNull();
  });
});

// A target the shop would refuse goes to the preview as "no button" (acrobot 36371)
/*
  THE NEWSLETTER ROW (kirakat-lablec-kep): a storefront without the row
  refuses a record with an unknown key, so an unset row sends no key at all.
*/
describe("previewRecord -- the newsletter row", () => {
  it("leaves the key out when unset, and snake-cases a set row", () => {
    const base = { texts: {}, slides: null, blocks: null, footer: null };
    expect("newsletter" in previewRecord(base)).toBe(false);
    expect("newsletter" in previewRecord({ ...base, newsletter: null })).toBe(
      false,
    );
    expect(
      previewRecord({
        ...base,
        newsletter: {
          enabled: true,
          title: "Hírlevél",
          text: "Iratkozz fel!",
          consentText: "Hozzájárulok.",
          button: "Feliratkozás",
        },
      }).newsletter,
    ).toEqual({
      enabled: true,
      title: "Hírlevél",
      text: "Iratkozz fel!",
      consent_text: "Hozzájárulok.",
      button: "Feliratkozás",
    });
  });
});

describe("previewRecord -- a refused button target", () => {
  it("sends null instead of a target the shop would refuse", () => {
    const record = previewRecord({
      texts: {},
      slides: [
        {
          eyebrow: "",
          title: "t",
          text: "",
          cta: "c",
          ctaHref: "https://maps.example/x",
          cta2: "d",
          cta2Href: "/hu/store",
          caption: "",
          caption2: "",
          imageUrl: null,
          imageAlt: "",
        },
      ],
      blocks: null,
      footer: null,
    });
    expect(record.slides?.[0]).toMatchObject({
      cta_href: null,
      cta2_href: "/hu/store",
    });
  });

  it("keeps a target on the shop's own YouTube or Facebook channel (the shop accepts it, commerce #1001), refuses a look-alike", () => {
    const record = previewRecord({
      texts: {},
      slides: [
        {
          eyebrow: "YouTube",
          title: "t",
          text: "",
          cta: "c",
          ctaHref: "https://www.youtube.com/@acropora",
          cta2: "d",
          cta2Href: "https://youtube.com.evil.example/x",
          caption: "",
          caption2: "",
          imageUrl: null,
          imageAlt: "",
        },
      ],
      blocks: null,
      footer: null,
    });
    expect(record.slides?.[0]).toMatchObject({
      cta_href: "https://www.youtube.com/@acropora",
      cta2_href: null,
    });
  });
});
