import "reflect-metadata";

import assert from "node:assert/strict";
import {
  after,
  afterEach,
  before,
  beforeEach,
  describe,
  it,
  mock,
} from "node:test";

import { Module, UnauthorizedException } from "@nestjs/common";
import { APP_GUARD, NestFactory, Reflector } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";

import { configureApp } from "../app.configuration.js";
import { AuthService } from "../auth/auth.service.js";
import { AuthGuard } from "../auth/guards/auth.guard.js";
import { PermissionGuard } from "../auth/guards/permission.guard.js";
import { GameStudioKeyController } from "./game-studio-key.controller.js";
import { GameStudioController } from "./game-studio.controller.js";
import {
  GameStudioEnabledGuard,
  GameStudioKeyGuard,
} from "./game-studio.guards.js";
import { GameStudioService } from "./game-studio.service.js";
import { IpRateLimiter } from "../common/ip-rate-limit.js";

/*
  THE DOOR, OVER HTTP, with the real global guards. What turns this red: the routes answering while the switch is off; a
  call let through without the studio key, or with a session token instead; the key opening the key list; a body field the
  DTO does not know; the brake not braking; the winner route not being a POST.
*/
const calls: unknown[][] = [];
const GOOD = `stk_${"g".repeat(43)}`;
const BAD = `stk_${"b".repeat(43)}`;
const looked: string[] = [];
const studio = {
  authenticate: async (key: string) => {
    looked.push(key);
    return key === GOOD ? { keyId: "k1", userId: "u1" } : null;
  },
  draws: async () => ({ draws: [] }),
  draw: async (target: unknown) => ({ target }),
  start: async (...args: unknown[]) => {
    calls.push(args);
    return { state: "drawn" };
  },
  listKeys: async () => [],
  createKey: async () => ({ key: "stk_new" }),
};
const auth = {
  resolveToken: async () => {
    throw new UnauthorizedException("Érvénytelen token.");
  },
};

@Module({
  controllers: [GameStudioController, GameStudioKeyController],
  providers: [
    { provide: GameStudioService, useValue: studio },
    { provide: AuthService, useValue: auth },
    Reflector,
    GameStudioEnabledGuard,
    GameStudioKeyGuard,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
})
class StudioTestModule {}

describe("the studio routes over HTTP", () => {
  let app: INestApplication;
  let base: string;
  const previous = process.env.GAME_STUDIO_DRAW_ENABLED;

  before(async () => {
    app = await NestFactory.create(StudioTestModule, { logger: false });
    configureApp(app);
    await app.listen(0);
    base = (await app.getUrl()).replace("[::1]", "127.0.0.1");
  });
  after(async () => {
    if (previous === undefined) delete process.env.GAME_STUDIO_DRAW_ENABLED;
    else process.env.GAME_STUDIO_DRAW_ENABLED = previous;
    await app.close();
  });
  beforeEach(() => {
    // the limiter counts in wall-clock minutes (IpRateLimiter, fixed window): the clock stands still, so the calls of one
    // test cannot fall into two windows and lose the count (a red CI run, 2026-12-31)
    mock.timers.enable({ apis: ["Date"], now: Date.now() });
    process.env.GAME_STUDIO_DRAW_ENABLED = "true";
    GameStudioKeyGuard.reads = new IpRateLimiter(60, 600);
    GameStudioKeyGuard.starts = new IpRateLimiter(6, 30);
    GameStudioKeyGuard.refusedReads = new IpRateLimiter(60, 600);
    GameStudioKeyGuard.refusedStarts = new IpRateLimiter(6, 30);
    calls.length = 0;
    looked.length = 0;
  });
  afterEach(() => mock.timers.reset());

  const call = (
    path: string,
    headers: Record<string, string> = {},
    body?: unknown,
  ) =>
    fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const KEY = { "x-studio-key": GOOD };
  const START = { kind: "WEEKLY", questionId: "q1" };

  it("is 404 while the switch is off, with a good key too", async () => {
    for (const value of [undefined, "TRUE", "1"]) {
      if (value === undefined) delete process.env.GAME_STUDIO_DRAW_ENABLED;
      else process.env.GAME_STUDIO_DRAW_ENABLED = value;
      assert.equal((await call("/game/studio/draws", KEY)).status, 404);
      assert.equal((await call("/game/studio/draw", KEY, START)).status, 404);
    }
    assert.equal(calls.length, 0);
  });

  it("needs the studio key and nothing else opens it", async () => {
    for (const headers of [
      {},
      { "x-studio-key": BAD },
      { authorization: `Bearer ${GOOD}` },
      { cookie: "acropora_session=anything" },
    ] as Record<string, string>[]) {
      const answer = await call("/game/studio/draw", headers, START);
      assert.equal(answer.status, 401, JSON.stringify(headers));
      assert.equal(
        ((await answer.json()) as { code: string }).code,
        "STUDIO_KEY",
      );
    }
    assert.equal(calls.length, 0);
  });

  it("starts with the key, answers 200 and no-store", async () => {
    const answer = await call("/game/studio/draw", KEY, START);
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get("cache-control"), "no-store");
    assert.equal(calls.length, 1);
    assert.equal(
      (await call("/game/studio/draw?kind=CHRISTMAS", KEY)).status,
      200,
    );
  });

  it("refuses an unknown kind and an extra field", async () => {
    assert.equal(
      (await call("/game/studio/draw", KEY, { kind: "OTHER" })).status,
      400,
    );
    assert.equal(
      (await call("/game/studio/draw", KEY, { ...START, winner: "x" })).status,
      400,
    );
    assert.equal(calls.length, 0);
  });

  it("the key does not reach the key list or make a key", async () => {
    assert.equal((await call("/game/studio-keys", KEY)).status, 401);
    assert.equal(
      (await call("/game/studio-keys", KEY, { name: "x", days: 1 })).status,
      401,
    );
  });

  it("the key list says whether the switch is on, and stays readable while it is off", async () => {
    const controller = app.get(GameStudioKeyController);
    assert.deepEqual(await controller.list(), { enabled: true, keys: [] });
    delete process.env.GAME_STUDIO_DRAW_ENABLED;
    assert.deepEqual(await controller.list(), { enabled: false, keys: [] });
  });

  const from = (address: string) => ({ "x-forwarded-for": address });
  const start = async (headers: Record<string, string>) =>
    (await call("/game/studio/draw", headers, START)).status;

  it("looks no key up for a header of the wrong shape", async () => {
    assert.equal(await start({ "x-studio-key": "stk_short" }), 401);
    assert.equal(await start({ "x-studio-key": `${GOOD}x` }), 401);
    assert.deepEqual(looked, []);
  });

  it("strangers spending the whole refused ceiling do not stop the studio's key", async () => {
    const answers: number[] = [];
    for (let i = 0; i < 40; i += 1)
      answers.push(await start(from(`198.51.100.${i}`)));
    assert.equal(answers.filter((a) => a === 401).length, 30);
    assert.equal(answers.filter((a) => a === 429).length, 10);
    assert.equal(await start(KEY), 200);
    assert.equal(calls.length, 1);
  });

  it("a forged first hop buys a stranger no extra allowance", async () => {
    for (let i = 0; i < 6; i += 1)
      assert.equal(await start(from(`10.0.0.${i}, 203.0.113.9`)), 401);
    assert.equal(await start(from("10.0.0.99, 203.0.113.9")), 429);
  });

  it("brakes the key's seventh start in a minute, on the key, wherever it comes from", async () => {
    for (let i = 0; i < 6; i += 1)
      assert.equal(await start({ ...KEY, ...from(`198.51.100.${i}`) }), 200);
    const answer = await call("/game/studio/draw", KEY, START);
    assert.equal(answer.status, 429);
    assert.equal(((await answer.json()) as { code: string }).code, "TOO_MANY");
    assert.equal((await call("/game/studio/draws", KEY)).status, 200);
  });

  it("records the address our proxy wrote, not the one the caller claims", async () => {
    await start({ ...KEY, ...from("192.0.2.1, 203.0.113.7") });
    assert.equal(calls[0]![2], "203.0.113.7");
  });
});
