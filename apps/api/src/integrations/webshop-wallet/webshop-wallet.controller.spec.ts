import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BadRequestException } from "@nestjs/common";

import type { LoyaltyWalletLinks } from "../../loyalty-wallet/loyalty-wallet.service.js";
import { WebshopWalletController } from "./webshop-wallet.controller.js";
import type { WebshopWalletRepository } from "./webshop-wallet.repository.js";

const ON: NodeJS.ProcessEnv = { LOYALTY_CARD: "on" };

function build(options: {
  linked?: Record<string, string>;
  links?: { apple: string | null; google: string | null } | null;
  environment?: NodeJS.ProcessEnv;
  /** The OS customers that have a card (not archived, with a number). */
  cards?: string[];
}) {
  const asked: string[] = [];
  const lookups: string[] = [];
  const repository = {
    osCustomerOfMedusa: async (id: string) => (
      lookups.push(id),
      options.linked?.[id] ?? null
    ),
    hasCard: async (id: string) => !!options.cards?.includes(id),
  } as unknown as WebshopWalletRepository;
  const wallet = {
    forCustomer: async (id: string) => (
      asked.push(id),
      options.links === undefined ? null : options.links
    ),
  } as unknown as LoyaltyWalletLinks;
  return {
    controller: new WebshopWalletController(
      repository,
      wallet,
      options.environment ?? ON,
    ),
    asked,
    lookups,
  };
}

/**
 * THE WEBSHOP'S WALLET LINKS (card cbbf69e9). WHAT TURNS THESE RED: a linked customer without the links; a customer who is not
 * linked, a switched-off card, or no platform set up that still hands out a card; an unlinked id reaching the link builder; a
 * malformed id reaching the database; the switch off but the lookup running anyway.
 */
describe("WebshopWalletController", () => {
  const links = {
    apple: "https://os.example/api/public/loyalty-wallet/apple/t1",
    google: "https://os.example/api/public/loyalty-wallet/google/t2",
  };

  it("gives the card's links to a linked customer", async () => {
    const { controller, asked } = build({ linked: { cus_1: "os_1" }, links });
    assert.deepEqual(await controller.links("cus_1"), { card: true, ...links });
    assert.deepEqual(asked, ["os_1"]);
  });

  it("keeps a platform that is not set up as null, the other stays", async () => {
    const { controller } = build({
      linked: { cus_1: "os_1" },
      links: { apple: null, google: links.google },
    });
    assert.deepEqual(await controller.links("cus_1"), {
      card: true,
      apple: null,
      google: links.google,
    });
  });

  it("answers card:false for a webshop customer linked to no OS customer, and builds no link", async () => {
    const { controller, asked } = build({ linked: {}, links });
    assert.deepEqual(await controller.links("cus_unknown"), { card: false });
    assert.deepEqual(asked, []);
  });

  it("says there is a card, with no link, when the Wallet builds none for a customer who has one (card 50df4bfe)", async () => {
    const { controller } = build({
      linked: { cus_1: "os_1" },
      links: null,
      cards: ["os_1"],
    });
    assert.deepEqual(await controller.links("cus_1"), {
      card: true,
      apple: null,
      google: null,
    });
  });

  it("answers card:false for an archived customer or one with no number", async () => {
    const { controller } = build({
      linked: { cus_1: "os_1" },
      links: null,
      cards: [],
    });
    assert.deepEqual(await controller.links("cus_1"), { card: false });
  });

  it("answers card:false with the card switched off, and looks nothing up", async () => {
    for (const environment of [
      {},
      { LOYALTY_CARD: "off" },
      { LOYALTY_CARD: "" },
    ]) {
      const { controller, asked, lookups } = build({
        linked: { cus_1: "os_1" },
        links,
        environment,
      });
      assert.deepEqual(await controller.links("cus_1"), { card: false });
      assert.deepEqual(asked, []);
      assert.deepEqual(lookups, []);
    }
  });

  it("refuses a malformed id before any lookup", async () => {
    for (const id of [
      "",
      "cus 1",
      "cus_1;drop",
      "../x",
      "a".repeat(65),
      "cus_1%00",
    ]) {
      const { controller, lookups } = build({
        linked: { cus_1: "os_1" },
        links,
      });
      await assert.rejects(controller.links(id), BadRequestException);
      assert.deepEqual(lookups, []);
    }
  });

  it("is marked no-store: a customer's links are kept by no cache", () => {
    const headers = Reflect.getMetadata(
      "__headers__",
      WebshopWalletController.prototype.links,
    ) as { name: string; value: string }[] | undefined;
    assert.ok(
      headers?.some(
        (h) => h.name === "Cache-Control" && h.value === "no-store",
      ),
    );
  });
});
