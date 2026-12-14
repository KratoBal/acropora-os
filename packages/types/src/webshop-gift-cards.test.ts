import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  parseWebshopGiftCardDesignsInput,
  parseWebshopGiftCardIssueInput,
} from "./webshop-gift-cards.js";

/* AZ AJÁNDÉKKÁRTYA KIADÁSA (495c0007). MI PIROSÍT: egy tört, nulla, túl nagy összeg vagy egy rossz e-mail átjut; az üres
   e-mail és megjegyzés nem null; a címzett e-mail nincs kisbetűsítve. */
describe("parseWebshopGiftCardIssueInput", () => {
  it("accepts a whole amount, an optional recipient and note, empty ones as null", () => {
    assert.deepEqual(
      parseWebshopGiftCardIssueInput({
        amount: 10000,
        recipientEmail: " Vevo@Example.TEST ",
        note: " születésnap ",
      }),
      {
        ok: true,
        value: {
          amount: 10000,
          recipientEmail: "vevo@example.test",
          note: "születésnap",
        },
      },
    );
    assert.deepEqual(
      parseWebshopGiftCardIssueInput({
        amount: 5000,
        recipientEmail: "",
        note: "",
      }),
      {
        ok: true,
        value: { amount: 5000, recipientEmail: null, note: null },
      },
    );
  });
  it("refuses a bad amount, a bad e-mail and a long note, by field", () => {
    for (const [over, field] of [
      [{ amount: 0 }, "amount"],
      [{ amount: 1500.5 }, "amount"],
      [{ amount: 1_000_001 }, "amount"],
      [{ amount: "10000" }, "amount"],
      [{ recipientEmail: "nem-email" }, "recipientEmail"],
      [{ note: "x".repeat(501) }, "note"],
    ] as const) {
      const parsed = parseWebshopGiftCardIssueInput({ amount: 10000, ...over });
      assert.equal(parsed.ok, false, JSON.stringify(over));
      if (!parsed.ok) assert.deepEqual(Object.keys(parsed.errors), [field]);
    }
  });
});

/* AZ AJÁNDÉKKÁRTYA DIZÁJNJAI (fc2b3d19, S3), a webshop szabályának tükre. MI PIROSÍT: hétnél több vagy kétszer szereplő slug
   átjut; egy slug, ami vásárlás design_id-je nem lehetne; egy üres vagy túl hosszú név; egy http, javascript: vagy protokoll-relatív
   kép; az üres kép nem null; a hiba nem a sorra és a mezőre szól. */
describe("parseWebshopGiftCardDesignsInput", () => {
  const d = (slug: string, over: Record<string, unknown> = {}) => ({
    slug,
    nameHu: "Karácsony",
    nameEn: "Christmas",
    imageUrl: "/images/karacsony.png",
    ...over,
  });

  it("accepts up to six, trims, and an empty picture is null", () => {
    const parsed = parseWebshopGiftCardDesignsInput({
      designs: [
        d(" korall ", { nameHu: " Korall ", imageUrl: " " }),
        d("zatony", { imageUrl: "https://cdn.example/z.png" }),
      ],
    });
    assert.deepEqual(parsed, {
      ok: true,
      value: [
        {
          slug: "korall",
          nameHu: "Korall",
          nameEn: "Christmas",
          imageUrl: null,
        },
        {
          slug: "zatony",
          nameHu: "Karácsony",
          nameEn: "Christmas",
          imageUrl: "https://cdn.example/z.png",
        },
      ],
    });
    assert.equal(
      parseWebshopGiftCardDesignsInput({
        designs: ["a", "b", "c", "d", "e", "f"].map((s) => d(s)),
      }).ok,
      true,
    );
    assert.equal(parseWebshopGiftCardDesignsInput({ designs: [] }).ok, true);
  });

  it("refuses a seventh, a slug twice, a bad slug, a bad name and a bad picture, by row and field", () => {
    const errors = (raw: unknown) => {
      const parsed = parseWebshopGiftCardDesignsInput(raw);
      assert.equal(parsed.ok, false);
      return Object.keys((parsed as { errors: Record<string, string> }).errors);
    };
    assert.deepEqual(
      errors({ designs: ["a", "b", "c", "d", "e", "f", "g"].map((s) => d(s)) }),
      ["designs"],
    );
    assert.deepEqual(errors({ designs: [d("a"), d("a")] }), ["designs.1.slug"]);
    for (const bad of ["Korall", "-a", "a b", "a".repeat(41), ""])
      assert.deepEqual(errors({ designs: [d(bad)] }), ["designs.0.slug"], bad);
    assert.deepEqual(errors({ designs: [d("a", { nameHu: " " })] }), [
      "designs.0.nameHu",
    ]);
    assert.deepEqual(
      errors({ designs: [d("a", { nameEn: "x".repeat(41) })] }),
      ["designs.0.nameEn"],
    );
    for (const bad of [
      "http://x.hu/a.png",
      "javascript:alert(1)",
      "//evil.example/a.png",
      "/\\evil.example",
      "data:image/png;base64,AA",
    ])
      assert.deepEqual(
        errors({ designs: [d("a", { imageUrl: bad })] }),
        ["designs.0.imageUrl"],
        bad,
      );
    assert.deepEqual(errors({}), ["designs"]);
  });

  it("a WebP képet elutasítja a levél miatt, a JPG-t és a PNG-t nem", () => {
    for (const bad of [
      "https://cdn.example/korall.webp",
      "https://cdn.example/korall.WEBP",
      "https://cdn.example/korall.webp?v=2",
      "/images/korall.webp#x",
    ]) {
      const r = parseWebshopGiftCardDesignsInput({
        designs: [d("a", { imageUrl: bad })],
      });
      assert.equal(r.ok, false, bad);
      if (!r.ok) assert.match(r.errors["designs.0.imageUrl"]!, /WebP/, bad);
    }
    for (const good of [
      "https://cdn.example/korall.jpg",
      "/images/korall.png",
      "https://cdn.example/webp-mappa/korall.jpeg",
    ])
      assert.equal(
        parseWebshopGiftCardDesignsInput({
          designs: [d("a", { imageUrl: good })],
        }).ok,
        true,
        good,
      );
  });
});
