import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";
import sharp from "sharp";

import {
  LoyaltyCardImagesService,
  type LoyaltyCardImageStore,
} from "../loyalty-card-texts/loyalty-card-images.service.js";
import { LoyaltyCardImagesController } from "./loyalty-card-images.controller.js";

/*
  A KÁRTYA KÉPEINEK VÉGPONTJAI (55864e4c). MI PIROSÍT: kapcsoló nélkül (vagy nem pontosan true-val) bármelyik végpont válaszol; egy
  ismeretlen helyre ír vagy olvas; fájl nélküli feltöltés átmegy; a felhasználó azonosítója nem jut a naplóig; a tartalom egy üres
  helyre is 200; a lista nem a hely-katalógus sorrendjében jön.
*/
const user = { id: "u1" } as AuthenticatedUser;
const ON = { MEDUSA_WEBSHOP_CUSTOMER_TEXTS: "true" };

function build(env: Record<string, string | undefined> = ON) {
  const rows = new Map<string, { sha256: string; content: Uint8Array }>();
  const calls: string[] = [];
  const store: LoyaltyCardImageStore = {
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
            updatedAt: new Date(),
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
  return {
    controller: new LoyaltyCardImagesController(
      new LoyaltyCardImagesService(store),
      env,
    ),
    calls,
  };
}

const file = async () =>
  ({
    buffer: await sharp({
      create: { width: 600, height: 300, channels: 3, background: "#224488" },
    })
      .png()
      .toBuffer(),
  }) as Express.Multer.File;

describe("LoyaltyCardImagesController", () => {
  it("without the switch (or with anything but true) every endpoint is 404 and nothing is touched", async () => {
    for (const env of [{}, { MEDUSA_WEBSHOP_CUSTOMER_TEXTS: "1" }]) {
      const { controller, calls } = build(env);
      await assert.rejects(async () => controller.list(), NotFoundException);
      await assert.rejects(
        async () => controller.upload("apple-strip", await file(), user),
        NotFoundException,
      );
      await assert.rejects(
        async () => controller.remove("apple-strip", user),
        NotFoundException,
      );
      await assert.rejects(
        controller.content("apple-strip"),
        NotFoundException,
      );
      assert.deepEqual(calls, []);
    }
  });

  it("the list is in the catalog's order; an upload carries the user to the store; the content is 404 where there is no picture", async () => {
    const { controller, calls } = build();
    assert.deepEqual(
      (await controller.list()).map((i) => [i.slot, i.present]),
      [
        ["apple-strip", false],
        ["google-hero", false],
      ],
    );
    await assert.rejects(controller.content("google-hero"), NotFoundException);
    const info = await controller.upload("google-hero", await file(), user);
    assert.equal(info.present, true);
    assert.deepEqual(calls, ["put:google-hero:u1"]);
    const streamed = await controller.content("google-hero");
    assert.ok(streamed);
    const removed = await controller.remove("google-hero", user);
    assert.equal(removed.present, false);
    assert.deepEqual(calls, ["put:google-hero:u1", "remove:google-hero:u1"]);
  });

  it("an unknown place is 404 on every verb, and an upload without a file is 400", async () => {
    const { controller, calls } = build();
    await assert.rejects(
      async () => controller.upload("nincs-ilyen", await file(), user),
      NotFoundException,
    );
    await assert.rejects(
      async () => controller.remove("nincs-ilyen", user),
      NotFoundException,
    );
    await assert.rejects(controller.content("nincs-ilyen"), NotFoundException);
    await assert.rejects(
      async () => controller.upload("apple-strip", undefined, user),
      BadRequestException,
    );
    assert.deepEqual(calls, []);
  });

  // t-20261203-torzskartya-szoveg-eles: the images live in the OS's own database, so the card being on is enough
  it("a kártya bekapcsolva (a webshop-szövegek kapcsolója nélkül) elérhető, kikapcsolva 404", async () => {
    const live = build({ LOYALTY_CARD: "on" });
    assert.equal((await live.controller.list()).length, 2);
    const info = await live.controller.upload(
      "google-hero",
      await file(),
      user,
    );
    assert.equal(info.present, true);
    for (const env of [{}, { LOYALTY_CARD: "off" }, { LOYALTY_CARD: "true" }]) {
      const { controller } = build(env);
      await assert.rejects(async () => controller.list(), NotFoundException);
    }
  });
});
