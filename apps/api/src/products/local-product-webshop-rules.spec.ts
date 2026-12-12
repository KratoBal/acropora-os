import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  missingForSale,
  webshopExclusionVerdict,
  webshopSellableVerdict,
  type WebshopFacts,
} from "./local-product-webshop-rules.js";

const ready = (overrides: Partial<WebshopFacts> = {}): WebshopFacts => ({
  origin: "LOCAL",
  catalogAuthority: "ACROPORA",
  webshopExcluded: false,
  webshopSellable: false,
  hasMedusaLink: false,
  activeVariantCount: 1,
  unpricedActiveVariants: 0,
  activeVariantsWithoutVat: 0,
  imageCount: 1,
  hasPrimaryWebshopCategory: true,
  hasWebshopSlug: true,
  ...overrides,
});

const codeOf = (verdict: ReturnType<typeof webshopSellableVerdict>) =>
  verdict.allowed ? "ok" : verdict.code;

describe("webshopExclusionVerdict", () => {
  it("lets a local product onto the webshop at any time, and refuses the exclusion while it is sellable or already projected", () => {
    assert.equal(
      webshopExclusionVerdict(ready({ webshopExcluded: true }), false).allowed,
      true,
    );
    assert.equal(webshopExclusionVerdict(ready(), true).allowed, true);
    const sellable = webshopExclusionVerdict(
      ready({ webshopSellable: true }),
      true,
    );
    assert.ok(!sellable.allowed && sellable.code === "SELLABLE");
    const linked = webshopExclusionVerdict(
      ready({ hasMedusaLink: true }),
      true,
    );
    assert.ok(!linked.allowed && linked.code === "LINKED");
    // a vásárolható jelölés szól először
    const both = webshopExclusionVerdict(
      ready({ webshopSellable: true, hasMedusaLink: true }),
      true,
    );
    assert.ok(!both.allowed && both.code === "SELLABLE");
  });

  it("does not touch a product that is already in the wanted state, even when sellable or linked", () => {
    assert.equal(
      webshopExclusionVerdict(
        ready({ webshopExcluded: true, webshopSellable: true }),
        true,
      ).allowed,
      true,
    );
  });

  it("refuses a UNAS-owned and a taken-over product", () => {
    for (const facts of [
      ready({ origin: "UNAS", catalogAuthority: "UNAS" }),
      ready({ catalogAuthority: "UNAS" }),
      ready({ origin: "UNAS", catalogAuthority: "ACROPORA" }),
      ready({ origin: null }),
    ]) {
      const verdict = webshopExclusionVerdict(facts, true);
      assert.ok(!verdict.allowed && verdict.code === "NOT_LOCAL");
    }
  });
});

describe("webshopSellableVerdict", () => {
  it("allows a complete local product", () => {
    assert.equal(webshopSellableVerdict(ready()).allowed, true);
  });

  it("names EVERY missing precondition, not only the first", () => {
    const verdict = webshopSellableVerdict(
      ready({
        webshopExcluded: true,
        unpricedActiveVariants: 1,
        activeVariantsWithoutVat: 1,
        imageCount: 0,
        hasPrimaryWebshopCategory: false,
        hasWebshopSlug: false,
      }),
    );
    assert.ok(!verdict.allowed && verdict.code === "NOT_READY");
    for (const part of [
      "ki van zárva",
      "bruttó eladási ár",
      "ÁFA-kulcs",
      "képe",
      "elsődleges webshop-kategóriája",
      "webshop-slugja",
    ])
      assert.ok(verdict.message.includes(part), `${part}: ${verdict.message}`);
  });

  it("refuses a product without an active variant", () => {
    assert.deepEqual(
      missingForSale(
        ready({
          activeVariantCount: 0,
          unpricedActiveVariants: 0,
          activeVariantsWithoutVat: 0,
        }),
      ),
      ["nincs aktív változata"],
    );
  });

  it("each missing item alone refuses it", () => {
    for (const overrides of [
      { webshopExcluded: true },
      { activeVariantCount: 0 },
      { unpricedActiveVariants: 1 },
      { activeVariantsWithoutVat: 1 },
      { imageCount: 0 },
      { hasPrimaryWebshopCategory: false },
      { hasWebshopSlug: false },
    ] as Array<Partial<WebshopFacts>>)
      assert.equal(
        codeOf(webshopSellableVerdict(ready(overrides))),
        "NOT_READY",
        JSON.stringify(overrides),
      );
  });

  it("does not tighten the sellable switch of a UNAS-owned or a taken-over product", () => {
    const empty = {
      webshopExcluded: true,
      activeVariantCount: 0,
      imageCount: 0,
      hasPrimaryWebshopCategory: false,
      hasWebshopSlug: false,
    };
    assert.equal(
      webshopSellableVerdict(
        ready({ origin: "UNAS", catalogAuthority: "UNAS", ...empty }),
      ).allowed,
      true,
    );
    assert.equal(
      webshopSellableVerdict(ready({ origin: "UNAS", ...empty })).allowed,
      true,
    );
  });
});
