import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import type { ArticleBodyInput } from "@acropora/types";

import type {
  ArticleRepository,
  ArticleSaveOutcome,
} from "./article.repository.js";
import { ArticleService } from "./article.service.js";

/*
  THE ARTICLE BODY SERVICE. What turns these red: a body stored outside the
  full profile (script, on*, an image from a foreign host); a cover or og image
  from a host not on RICH_TEXT_IMAGE_HOSTS; a link to a product or a taxon that
  does not exist; an outcome of the store said wrongly (an approved article
  edited silently must be a 409, not a 200).
*/
const ENV = { RICH_TEXT_IMAGE_HOSTS: "static.acropora.hu" };

function setup(
  outcome: ArticleSaveOutcome = "ok",
  known: { products?: number; taxa?: string[] } = {},
  channel: string | null = "ARTICLE",
) {
  const saved: ArticleBodyInput[] = [];
  const repository = {
    channelOf: async () => channel,
    detail: async () => null,
    editable: async () => true,
    taxonOptions: async () => [
      { key: "ACROPORA", rank: "GENUS", label: "Acropora" },
    ],
    countProducts: async (ids: readonly string[]) =>
      known.products ?? ids.length,
    knownTaxonKeys: async (keys: readonly string[]) =>
      new Set(known.taxa ?? keys),
    save: async (_id: string, input: ArticleBodyInput) => {
      saved.push(input);
      return outcome;
    },
  } as unknown as ArticleRepository;
  return { service: new ArticleService(repository, ENV), saved };
}

const body = (over: Record<string, unknown> = {}) => ({
  slug: "zold-acropora",
  excerpt: "Bevezető",
  bodyHtml: "<p>Szöveg</p>",
  coverImageUrl: "https://static.acropora.hu/a.jpg",
  coverImageAlt: "Kép",
  channels: ["WEBSHOP_BLOG"],
  byline: null,
  seoTitle: null,
  metaDescription: null,
  ogImageUrl: null,
  noindex: false,
  productIds: ["clx0abc123"],
  taxonKeys: ["ACROPORA"],
  ...over,
});

/*
  WHAT THE EDITOR LOADS: the same image host list the save cleans with (a
  malformed entry dropped), and the taxon options, so the editor needs no
  knowledge.view. What turns this red: the editor offered a different list
  than the save uses, or the taxa missing from the answer.
*/
describe("ArticleService.get", () => {
  it("returns the body with the save's image hosts and the taxon options", async () => {
    const repository = {
      detail: async () => null,
      editable: async () => true,
      taxonOptions: async () => [
        { key: "ACROPORA", rank: "GENUS", label: "Acropora" },
      ],
    } as unknown as ArticleRepository;
    const service = new ArticleService(repository, {
      RICH_TEXT_IMAGE_HOSTS: "static.acropora.hu, nem hoszt",
    });
    assert.deepEqual(await service.get("c1"), {
      article: null,
      editable: true,
      imageHosts: ["static.acropora.hu"],
      // no storefront in this environment: the preview opens no shop path
      shopOrigin: null,
      taxonOptions: [{ key: "ACROPORA", rank: "GENUS", label: "Acropora" }],
    });
  });

  // 7be53cec: production keeps the preview off, and the description's shop links still have to lead somewhere
  it("opens the shop links at the new shop's own address, preview or not", async () => {
    const repository = {
      detail: async () => null,
      editable: async () => true,
      taxonOptions: async () => [],
    } as unknown as ArticleRepository;
    const service = new ArticleService(repository, {
      HOMEPAGE_STOREFRONT_URL: "https://shop-staging.example.hu",
      WEBSHOP_PUBLIC_URL: "https://shop.example.hu/hu",
    });
    assert.equal(
      (await service.get("c1")).shopOrigin,
      "https://shop.example.hu",
    );
  });

  it("gives the preview the test storefront, where its preview is allowed", async () => {
    const repository = {
      detail: async () => null,
      editable: async () => true,
      taxonOptions: async () => [],
    } as unknown as ArticleRepository;
    const service = new ArticleService(repository, {
      MEDUSA_PROJECT_HOMEPAGE_CONTENT: "true",
      HOMEPAGE_PREVIEW_ALLOWED: "true",
      HOMEPAGE_STOREFRONT_URL: "https://shop-staging.example.hu",
    });
    assert.equal(
      (await service.get("c1")).shopOrigin,
      "https://shop-staging.example.hu",
    );
  });
});

describe("ArticleService.save", () => {
  it("stores the body through the full profile with the environment's image hosts", async () => {
    const { service, saved } = setup();
    await service.save(
      "c1",
      body({
        bodyHtml:
          '<h2 onclick="x()">Cím</h2><script>alert(1)</script><p><img src="https://static.acropora.hu/b.jpg"><img src="https://tracker.example/p.gif"></p><table><tbody><tr><td>t</td></tr></tbody></table>',
      }),
      "u-1",
    );
    assert.equal(
      saved[0]?.bodyHtml,
      '<h2>Cím</h2><p><img src="https://static.acropora.hu/b.jpg"></p><table><tbody><tr><td>t</td></tr></tbody></table>',
    );
  });

  it("refuses a cover or og image from a foreign host", async () => {
    const { service, saved } = setup();
    for (const field of ["coverImageUrl", "ogImageUrl"])
      await assert.rejects(
        service.save(
          "c1",
          body({ [field]: "https://tracker.example/a.jpg" }),
          "u-1",
        ),
        BadRequestException,
        field,
      );
    assert.equal(saved.length, 0);
  });

  it("refuses a missing product or an unknown taxon before the store", async () => {
    const missing = setup("ok", { products: 0 });
    await assert.rejects(
      missing.service.save("c1", body(), "u-1"),
      BadRequestException,
    );
    const unknown = setup("ok", { taxa: [] });
    await assert.rejects(unknown.service.save("c1", body(), "u-1"), /ACROPORA/);
    assert.equal(missing.saved.length + unknown.saved.length, 0);
  });

  it("refuses an invalid body before the store", async () => {
    const { service, saved } = setup();
    await assert.rejects(
      service.save("c1", body({ slug: "Rossz Slug" }), "u-1"),
      BadRequestException,
    );
    assert.equal(saved.length, 0);
  });

  it("says each refusal of the store in its own words", async () => {
    for (const [outcome, error] of [
      ["missing", NotFoundException],
      ["not-article", ConflictException],
      ["not-editable", ConflictException],
      ["slug-taken", ConflictException],
      ["channel-not-allowed", BadRequestException],
    ] as const) {
      const { service } = setup(outcome);
      await assert.rejects(service.save("c1", body(), "u-1"), error, outcome);
    }
  });

  /*
    THE VIDEO SCRIPT (R4). What turns these red: a webshop or ReefClub channel stored on a script (it would carry a place to
    show on, and the editor would offer it); an article saved without a channel; an item that is no article and no script, or
    no item at all, reaching the store.
  */
  it("a video script is stored with no channel; a channel on it is refused before the store", async () => {
    const script = setup("ok", {}, "VIDEO_SCRIPT");
    await script.service.save("c1", body({ channels: [] }), "u-1");
    assert.deepEqual(script.saved[0]?.channels, []);
    for (const channels of [["WEBSHOP_BLOG"], ["REEFCLUB"]]) {
      const refused = setup("ok", {}, "VIDEO_SCRIPT");
      await assert.rejects(
        refused.service.save("c1", body({ channels }), "u-1"),
        /video script shows nowhere/,
      );
      assert.equal(refused.saved.length, 0);
    }
    // CONTROL: an article still needs a place to show
    const article = setup("ok", {}, "ARTICLE");
    await assert.rejects(
      article.service.save("c1", body({ channels: [] }), "u-1"),
      BadRequestException,
    );
    assert.equal(article.saved.length, 0);
  });

  it("an item that is no article or script is a 409, a missing item a 404, both before the store", async () => {
    const post = setup("ok", {}, "FACEBOOK_POST");
    await assert.rejects(
      post.service.save("c1", body(), "u-1"),
      ConflictException,
    );
    const missing = setup("ok", {}, null);
    await assert.rejects(
      missing.service.save("c1", body(), "u-1"),
      NotFoundException,
    );
    assert.equal(post.saved.length + missing.saved.length, 0);
  });
});
