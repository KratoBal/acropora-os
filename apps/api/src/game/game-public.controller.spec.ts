import "reflect-metadata";

import assert from "node:assert/strict";
import { lastHopAddress } from "../common/ip-rate-limit.js";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { Module } from "@nestjs/common";
import { APP_GUARD, NestFactory, Reflector } from "@nestjs/core";

import { configureApp } from "../app.configuration.js";
import { AuthService } from "../auth/auth.service.js";
import { AuthGuard } from "../auth/guards/auth.guard.js";
import { PermissionGuard } from "../auth/guards/permission.guard.js";
import { GAME_GRAND_PRIZE_PICTURE_PATH } from "./game-grand-prize-picture.js";
import { GameService } from "./game.service.js";
import { clientKey, GamePublicController } from "./game-public.controller.js";

/*
  THE PUBLIC ENDPOINTS' LIMITS (barracuda on #2254; acrobot 43965). What turns this red: the limit keyed on a hop the
  caller writes (a forged first hop would buy a fresh allowance); the page's vouched visitor address taken without
  the shared secret, with a wrong one, or in a shape that is no address; and, with the secret, the visitors behind the
  page's one server sharing one allowance (the 61st page load of a campaign minute answered 429).
*/
const SECRET = "teszt-titok-0123456789";

const asked: string[] = [];
@Module({
  controllers: [GamePublicController],
  providers: [
    {
      provide: GameService,
      useValue: {
        prizeImage: async (id: string) => (asked.push(id), null),
      },
    },
    { provide: AuthService, useValue: {} },
    Reflector,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
})
class PublicTestModule {}
const viaPage = (ip: string, secret = SECRET) => ({
  headers: {
    "x-forwarded-for": `${ip}, 10.0.0.7`,
    "x-jatek-client-ip": ip,
    "x-jatek-proxy-secret": secret,
  },
  ip: "10.0.0.7",
});

describe("the key of the public limits", () => {
  it("the last hop, which the caller cannot write, when nothing vouches", () => {
    assert.equal(
      lastHopAddress({ headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" } }),
      "5.6.7.8",
    );
    assert.equal(lastHopAddress({ headers: {}, ip: "9.9.9.9" }), "9.9.9.9");
  });

  it("the visitor the page vouches for, only with the right secret and an address-shaped value", () => {
    assert.equal(
      clientKey(viaPage("198.51.100.4"), SECRET),
      "jatek:198.51.100.4",
    );
    assert.equal(
      clientKey(viaPage("198.51.100.4", "rossz"), SECRET),
      "10.0.0.7",
    );
    assert.equal(clientKey(viaPage("198.51.100.4"), undefined), "10.0.0.7");
    assert.equal(clientKey(viaPage("nem cim; drop"), SECRET), "10.0.0.7");
  });

  it("with the secret, a campaign minute's visitors behind the page's one address are not one allowance", async () => {
    const before = process.env.JATEK_PROXY_SECRET;
    process.env.JATEK_PROXY_SECRET = SECRET;
    try {
      const game = {
        current: async () => ({ question: null }),
        confirm: async () => ({ status: "CONFIRMED", week: "2026-W45" }),
      };
      const controller = new GamePublicController(game as never);
      for (let i = 0; i < 200; i++)
        await controller.current(viaPage(`198.51.100.${i}`) as never);
      for (let i = 0; i < 100; i++)
        await controller.confirm(
          { token: "x" } as never,
          viaPage(`203.0.113.${i}`) as never,
        );
    } finally {
      if (before === undefined) delete process.env.JATEK_PROXY_SECRET;
      else process.env.JATEK_PROXY_SECRET = before;
    }
  });
});

/* What turns this red: the picture behind a login, or `fodij` read as a question's id, or other bytes than the stored photo. */
describe("the grand prize's picture over HTTP", () => {
  it("answers 200 without any credential, and is not looked up as a question", async () => {
    const app = await NestFactory.create(PublicTestModule, { logger: false });
    configureApp(app);
    await app.listen(0);
    try {
      const base = (await app.getUrl()).replace("[::1]", "127.0.0.1");
      const answer = await fetch(`${base}${GAME_GRAND_PRIZE_PICTURE_PATH}`);
      assert.equal(answer.status, 200);
      assert.equal(answer.headers.get("content-type"), "image/jpeg");
      const bytes = Buffer.from(await answer.arrayBuffer());
      assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
      assert.ok(
        bytes.equals(
          readFileSync(
            new URL("../../assets/game/grand-prize.jpg", import.meta.url),
          ),
        ),
      );
      assert.deepEqual(asked, []);
    } finally {
      await app.close();
    }
  });
});
